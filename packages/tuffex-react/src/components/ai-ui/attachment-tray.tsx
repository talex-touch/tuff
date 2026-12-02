import type { HTMLAttributes, MouseEvent } from 'react'
import type { TxIconChipTone } from '../base-a/primitives'
import type { TxImagePreviewActionEvent, TxImagePreviewProps } from '../base-b/media'
import type { TxAiAttachment, TxAiAttachmentFile, TxAiAttachmentImage } from './shared-types'
import { forwardRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxIconChip } from '../base-a/primitives'
import { TxImagePreview } from '../base-b/media'

/** Human file size: B under 1KB, then KB/MB/GB with one decimal. */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0)
    return ''
  if (bytes < 1024)
    return `${Math.round(bytes)} B`

  const units = ['KB', 'MB', 'GB'] as const
  let value = bytes
  let unit: string = 'B'
  for (const next of units) {
    if (value < 1024)
      break
    value /= 1024
    unit = next
  }
  return `${value.toFixed(1)} ${unit}`
}

interface AttachmentFileBadge {
  label: string
  tone: TxIconChipTone
}

const EXT_TONE: Record<string, TxIconChipTone> = {
  'pdf': 'red',
  'csv': 'green',
  'xls': 'green',
  'xlsx': 'green',
  'numbers': 'green',
  'doc': 'accent',
  'docx': 'accent',
  'md': 'accent',
  'markdown': 'accent',
  'pages': 'accent',
  'rtf': 'accent',
  'zip': 'orange',
  'tar': 'orange',
  'gz': 'orange',
  'tgz': 'orange',
  'rar': 'orange',
  '7z': 'orange',
  'ppt': 'orange',
  'pptx': 'orange',
  'key': 'orange',
  'json': 'ink',
  'ts': 'ink',
  'tsx': 'ink',
  'js': 'ink',
  'jsx': 'ink',
  'vue': 'ink',
  'yml': 'ink',
  'yaml': 'ink',
  'xml': 'ink',
  'html': 'ink',
  'css': 'ink',
  'scss': 'ink',
  'py': 'ink',
  'rs': 'ink',
  'go': 'ink',
  'sh': 'ink',
  'sql': 'ink',
}

const LABEL_ALIAS: Record<string, string> = {
  markdown: 'MD',
  numbers: 'XLS',
  pages: 'DOC',
  yaml: 'YML',
}

function extensionFromName(name: string): string {
  const trimmed = name.trim()
  const dot = trimmed.lastIndexOf('.')
  if (dot <= 0 || dot === trimmed.length - 1)
    return ''
  const ext = trimmed.slice(dot + 1).toLowerCase()
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : ''
}

function extensionFromMime(mime?: string): string {
  if (!mime)
    return ''
  const lower = (mime.toLowerCase().split(';')[0] ?? '').trim()
  if (lower === 'application/pdf')
    return 'pdf'
  if (lower === 'text/csv')
    return 'csv'
  if (lower === 'text/markdown')
    return 'md'
  if (lower === 'text/plain')
    return 'txt'
  if (lower === 'application/json')
    return 'json'
  if (lower === 'application/zip' || lower === 'application/x-zip-compressed')
    return 'zip'
  return ''
}

function resolveAttachmentFileBadge(name: string, mime?: string): AttachmentFileBadge | null {
  const ext = extensionFromName(name) || extensionFromMime(mime)
  if (!ext)
    return null
  const label = LABEL_ALIAS[ext] ?? ext.slice(0, 4).toUpperCase()
  const tone = EXT_TONE[ext] ?? 'neutral'
  return { label, tone }
}

export type AttachmentTrayPreviewProps = Omit<
  TxImagePreviewProps,
  'images' | 'failed' | 'label' | 'previousLabel' | 'nextLabel' | 'closeLabel' | 'zoomInLabel' | 'zoomOutLabel' | 'resetLabel' | 'failedText' | 'open' | 'index' | 'onOpenChange' | 'onIndexChange' | 'onError' | 'onAction'
>

export type FileAttachmentItem = TxAiAttachmentFile & { progress?: number, uploading?: boolean }
export type ImageAttachmentItem = TxAiAttachmentImage & { progress?: number, uploading?: boolean }

export interface AttachmentChipProps {
  attachment: FileAttachmentItem
  removable?: boolean
  removeLabel?: string
  cancelLabel?: string
  sizeFormatter?: (bytes: number) => string
}

export interface TxAttachmentChipProps
  extends AttachmentChipProps,
  Omit<HTMLAttributes<HTMLSpanElement>, keyof AttachmentChipProps | 'children'> {
  onRemove?: (id: string) => void
  onCancel?: (id: string) => void
  onOpen?: (attachment: FileAttachmentItem) => void
}

export const TxAttachmentChip = forwardRef<HTMLSpanElement, TxAttachmentChipProps>((
  {
    attachment,
    removable = false,
    removeLabel = 'Remove attachment',
    cancelLabel = 'Cancel upload',
    sizeFormatter,
    onRemove,
    onCancel,
    onOpen,
    className,
    ...rest
  },
  ref,
) => {
  const sizeText = attachment.size === undefined ? '' : (sizeFormatter ?? formatSize)(attachment.size)
  const percent = Math.round(Math.min(1, Math.max(0, attachment.progress ?? 0)) * 100)
  const progressText = attachment.progress === undefined ? '' : `${percent}%`
  const fileBadge = resolveAttachmentFileBadge(attachment.name, attachment.mime)

  const handleAction = (): void => {
    if (attachment.uploading)
      onCancel?.(attachment.id)
    else
      onRemove?.(attachment.id)
  }

  return (
    <span
      ref={ref}
      className={cn('tx-attachment-chip', { 'is-uploading': attachment.uploading }, className)}
      data-id={attachment.id}
      {...rest}
    >
      <button
        type="button"
        className="tx-attachment-chip__body"
        title={attachment.name}
        onClick={() => onOpen?.(attachment)}
      >
        <span className="tx-attachment-chip__icon" aria-hidden="true">
          {fileBadge
            ? (
                <TxIconChip
                  size={30}
                  radius={7}
                  fontSize={10}
                  tone={fileBadge.tone}
                  label={fileBadge.label}
                />
              )
            : (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
                  <path d="M14 3v5h5" />
                </svg>
              )}
        </span>
        <span className="tx-attachment-chip__info">
          <span className="tx-attachment-chip__name">{attachment.name}</span>
          {attachment.uploading
            ? <span className="tx-attachment-chip__meta">{progressText}</span>
            : sizeText
              ? <span className="tx-attachment-chip__meta">{sizeText}</span>
              : null}
        </span>
        {attachment.uploading && (
          <span
            className="tx-attachment-chip__progress"
            aria-hidden="true"
            style={{ backgroundSize: `${percent}% 100%` }}
          />
        )}
      </button>

      {(attachment.uploading || removable) && (
        <button
          type="button"
          className="tx-attachment-chip__action"
          aria-label={attachment.uploading ? cancelLabel : removeLabel}
          onClick={handleAction}
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </span>
  )
})

TxAttachmentChip.displayName = 'TxAttachmentChip'

const RING_RADIUS = 8
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function AttachmentThumb({
  attachment,
  removable,
  broken,
  openLabel,
  removeLabel,
  cancelLabel,
  onOpen,
  onRemove,
  onCancel,
  onError,
}: {
  attachment: ImageAttachmentItem
  removable: boolean
  broken: boolean
  openLabel: string
  removeLabel: string
  cancelLabel: string
  onOpen: () => void
  onRemove: (id: string) => void
  onCancel: (id: string) => void
  onError: () => void
}) {
  const clamped = Math.min(1, Math.max(0, attachment.progress ?? 0))
  const ringOffset = RING_CIRCUMFERENCE * (1 - clamped)

  const handleOpen = (event: MouseEvent<HTMLButtonElement>): void => {
    event.currentTarget.focus()
    onOpen()
  }

  const handleAction = (): void => {
    if (attachment.uploading)
      onCancel(attachment.id)
    else
      onRemove(attachment.id)
  }

  return (
    <div
      className={cn('tx-attachment-tray__cell', { 'is-uploading': attachment.uploading })}
      data-id={attachment.id}
    >
      <button
        type="button"
        className="tx-attachment-tray__thumb"
        aria-label={openLabel}
        onClick={handleOpen}
      >
        {broken
          ? (
              <svg className="tx-attachment-tray__broken" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="m3 16 5-5 4 4 3-3 6 6" />
                <path d="m2 2 20 20" />
              </svg>
            )
          : (
              <img
                src={attachment.url}
                alt={attachment.name ?? ''}
                loading="lazy"
                onError={onError}
              />
            )}
      </button>

      {attachment.uploading && (
        <span className="tx-attachment-tray__progress" aria-hidden="true">
          <svg viewBox="0 0 20 20" width="26" height="26" fill="none" strokeWidth="2.5">
            <circle cx="10" cy="10" r={RING_RADIUS} stroke="#fff" strokeOpacity="0.55" />
            <circle
              className="tx-attachment-tray__progress-arc"
              cx="10"
              cy="10"
              r={RING_RADIUS}
              stroke="currentColor"
              strokeLinecap="round"
              transform="rotate(-90 10 10)"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={ringOffset}
            />
          </svg>
        </span>
      )}

      {(attachment.uploading || removable) && (
        <button
          type="button"
          className="tx-attachment-tray__remove"
          aria-label={attachment.uploading ? cancelLabel : removeLabel}
          onClick={handleAction}
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  )
}

export interface AttachmentTrayProps {
  attachments: TxAiAttachment[]
  removable?: boolean
  previewTitle?: string
  previousLabel?: string
  nextLabel?: string
  closeLabel?: string
  zoomInLabel?: string
  zoomOutLabel?: string
  resetLabel?: string
  failedText?: string
  removeLabel?: string
  cancelLabel?: string
  sizeFormatter?: (bytes: number) => string
  openLabelFormatter?: (name: string) => string
  previewProps?: AttachmentTrayPreviewProps
}

export interface TxAttachmentTrayProps
  extends AttachmentTrayProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof AttachmentTrayProps | 'children'> {
  onRemove?: (id: string) => void
  onCancel?: (id: string) => void
  onOpen?: (attachment: TxAiAttachmentFile) => void
  onAction?: (payload: TxImagePreviewActionEvent) => void
}

export const TxAttachmentTray = forwardRef<HTMLDivElement, TxAttachmentTrayProps>((
  {
    attachments,
    removable = false,
    previewTitle = 'Preview',
    previousLabel = 'Previous image',
    nextLabel = 'Next image',
    closeLabel = 'Close',
    zoomInLabel = 'Zoom in',
    zoomOutLabel = 'Zoom out',
    resetLabel = 'Fit to screen',
    failedText = 'This image could not be loaded',
    removeLabel = 'Remove attachment',
    cancelLabel = 'Cancel upload',
    sizeFormatter,
    openLabelFormatter,
    previewProps,
    onRemove,
    onCancel,
    onOpen,
    onAction,
    className,
    ...rest
  },
  ref,
) => {
  const images = attachments.filter((item): item is ImageAttachmentItem => item.kind === 'image')
  const files = attachments.filter((item): item is FileAttachmentItem => item.kind === 'file')

  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set())
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerIndex, setViewerIndex] = useState(0)

  const markFailed = (url: string): void => {
    setFailedUrls((prev) => {
      if (prev.has(url))
        return prev
      const next = new Set(prev)
      next.add(url)
      return next
    })
  }

  const openLabel = (image: ImageAttachmentItem): string => {
    const name = image.name ?? image.id
    return openLabelFormatter ? openLabelFormatter(name) : `${previewTitle}: ${name}`
  }

  const openViewer = (index: number): void => {
    setViewerIndex(index)
    setViewerOpen(true)
  }

  return (
    <div ref={ref} className={cn('tx-attachment-tray', className)} {...rest}>
      {images.length > 0 && (
        <div className="tx-attachment-tray__grid">
          {images.map((image, index) => (
            <AttachmentThumb
              key={image.id}
              attachment={image}
              removable={removable}
              broken={failedUrls.has(image.url)}
              openLabel={openLabel(image)}
              removeLabel={removeLabel}
              cancelLabel={cancelLabel}
              onOpen={() => openViewer(index)}
              onRemove={id => onRemove?.(id)}
              onCancel={id => onCancel?.(id)}
              onError={() => markFailed(image.url)}
            />
          ))}
        </div>
      )}

      {files.length > 0 && (
        <div className="tx-attachment-tray__files">
          {files.map(file => (
            <TxAttachmentChip
              key={file.id}
              attachment={file}
              removable={removable}
              removeLabel={removeLabel}
              cancelLabel={cancelLabel}
              sizeFormatter={sizeFormatter}
              onRemove={onRemove}
              onCancel={onCancel}
              onOpen={onOpen}
            />
          ))}
        </div>
      )}

      {viewerOpen && images.length > 0 && (
        <TxImagePreview
          {...previewProps}
          open={viewerOpen}
          index={viewerIndex}
          images={images.map(img => ({ url: img.url, name: img.name }))}
          failed={failedUrls}
          label={previewTitle}
          previousLabel={previousLabel}
          nextLabel={nextLabel}
          closeLabel={closeLabel}
          zoomInLabel={zoomInLabel}
          zoomOutLabel={zoomOutLabel}
          resetLabel={resetLabel}
          failedText={failedText}
          onOpenChange={setViewerOpen}
          onIndexChange={setViewerIndex}
          onError={url => markFailed(url)}
          onAction={onAction}
        />
      )}
    </div>
  )
})

TxAttachmentTray.displayName = 'TxAttachmentTray'
