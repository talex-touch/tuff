import type { HTMLAttributes } from 'react'
import type { TxCardBackground } from '../TxCard'
import { forwardRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxButton } from '../TxButton'
import { TxCard } from '../TxCard'
import { TxCheckbox } from '../TxCheckbox'
import { TxTag } from '../TxTag'

export type ToolConfirmationRisk = 'read' | 'write' | 'execute'

export interface ToolConfirmationDecision {
  remember: boolean
}

export interface TxToolConfirmationProps extends HTMLAttributes<HTMLDivElement> {
  toolName: string
  summary?: string
  /** Serialized input preview, shown preformatted. */
  input?: string
  risk?: ToolConfirmationRisk
  /** Surface background; defaults to `refraction` per TuffEx design rules. */
  background?: TxCardBackground
  allowLabel?: string
  denyLabel?: string
  rememberLabel?: string
  riskLabels?: Partial<Record<ToolConfirmationRisk, string>>
  /** Invoked ONLY on explicit user click of the Allow button (never auto-approved). */
  onApprove?: (payload: ToolConfirmationDecision) => void
  /** Invoked ONLY on explicit user click of the Deny button. */
  onDeny?: (payload: ToolConfirmationDecision) => void
}

const DEFAULT_RISK_LABELS: Record<ToolConfirmationRisk, string> = {
  read: 'Read-only',
  write: 'Writes data',
  execute: 'Executes',
}

/**
 * TxToolConfirmation — explicit human-in-the-loop safety gate for AI tool execution.
 * Never auto-approves; requires explicit user activation of Allow or Deny.
 */
export const TxToolConfirmation = forwardRef<HTMLDivElement, TxToolConfirmationProps>((
  {
    toolName,
    summary,
    input,
    risk = 'read',
    background = 'refraction',
    allowLabel = 'Allow',
    denyLabel = 'Deny',
    rememberLabel = 'Remember for this session',
    riskLabels,
    onApprove,
    onDeny,
    className,
    ...rest
  },
  ref,
) => {
  // Safety invariant: always starts unchecked; never auto-approves.
  const [remember, setRemember] = useState(false)

  const riskLabel = riskLabels?.[risk] ?? DEFAULT_RISK_LABELS[risk]
  const dangerous = risk !== 'read'

  const riskColor = risk === 'write'
    ? 'var(--tx-color-warning)'
    : risk === 'execute'
      ? 'var(--tx-color-danger)'
      : 'var(--tx-color-primary)'

  const allowVariant: 'primary' | 'warning' | 'danger' = risk === 'write'
    ? 'warning'
    : risk === 'execute'
      ? 'danger'
      : 'primary'

  return (
    <TxCard
      ref={ref}
      className={cn('tx-tool-confirmation', className)}
      data-risk={risk}
      variant="solid"
      background={background}
      padding={12}
      radius={16}
      role="group"
      aria-label={`${toolName} confirmation`}
      {...rest}
    >
      <div className="tx-tool-confirmation__head">
        <span className="tx-tool-confirmation__icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
          </svg>
        </span>
        <span className="tx-tool-confirmation__name">{toolName}</span>
        <TxTag
          className="tx-tool-confirmation__risk"
          label={riskLabel}
          color={riskColor}
          size="sm"
          variant="outline"
          pill
        />
      </div>

      {summary && <p className="tx-tool-confirmation__summary">{summary}</p>}
      {input && <pre className="tx-tool-confirmation__input">{input}</pre>}

      <div className="tx-tool-confirmation__actions">
        <TxCheckbox
          checked={remember}
          onChange={setRemember}
          className="tx-tool-confirmation__remember"
          label={rememberLabel}
        />
        <div className="tx-tool-confirmation__buttons">
          <TxButton
            className="tx-tool-confirmation__deny"
            size="sm"
            variant="ghost"
            onClick={() => onDeny?.({ remember })}
          >
            {denyLabel}
          </TxButton>
          <TxButton
            className={cn('tx-tool-confirmation__allow', { 'is-dangerous': dangerous })}
            size="sm"
            variant={allowVariant}
            plain={dangerous}
            onClick={() => onApprove?.({ remember })}
          >
            {allowLabel}
          </TxButton>
        </div>
      </div>
    </TxCard>
  )
})

TxToolConfirmation.displayName = 'TxToolConfirmation'
