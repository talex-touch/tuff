import type { TxDomAttrs } from '@talex-touch/tuffex-v1-machines'

const ATTR_TO_REACT: Readonly<Record<string, string>> = {
  class: 'className',
  for: 'htmlFor',
  tabindex: 'tabIndex',
  readonly: 'readOnly',
  novalidate: 'noValidate',
  inputmode: 'inputMode',
  autocomplete: 'autoComplete',
  maxlength: 'maxLength',
}

/**
 * Converts framework-neutral HTML/ARIA/data attributes from `@talex-touch/tuffex-v1-machines`
 * into React DOM props without allocating extra reactive graphs.
 */
export function toReactProps(attrs: TxDomAttrs): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined)
      continue
    const mapped = ATTR_TO_REACT[key] ?? key
    out[mapped] = value
  }
  return out
}
