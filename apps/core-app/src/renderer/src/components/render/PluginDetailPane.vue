<script setup lang="ts" name="PluginDetailPane">
import type { TuffItem } from '@talex-touch/utils'
import type {
  TuffDeclarativeBarAction,
  TuffDeclarativeTabOption,
  TuffHostTicker,
  TuffItemDetail
} from '@talex-touch/utils/core-box'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxMarkdownView } from '@talex-touch/tuffex/markdown-view'
import { TxScroll } from '@talex-touch/tuffex/scroll'
import { sanitizePluginSvg, validateSwatchColor } from '@talex-touch/utils/core-box'
import { hasNavigator, hasWindow, isElectronRenderer } from '@talex-touch/utils/env'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { ClipboardEvents } from '@talex-touch/utils/transport/events'
import { computed, defineAsyncComponent, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import PluginHostTicker from './PluginHostTicker.vue'

const COREBOX_META_ACTION_EVENT = 'corebox:meta-action'

const DeclarativeViewHost = defineAsyncComponent(() =>
  import('./declarative/DeclarativeViewHost.vue').then((m) => m.default)
)

const props = defineProps<{
  item?: TuffItem
  detail?: TuffItemDetail
}>()

const { t } = useI18n()
const transport = isElectronRenderer() ? useTuffTransport() : null

const resolvedDetail = computed<TuffItemDetail | undefined>(
  () => props.detail ?? props.item?.render?.detail ?? props.item?.detail
)

const hasExtendedDeclarative = computed(() =>
  Boolean(
    resolvedDetail.value?.codeBlock ||
    resolvedDetail.value?.tabFilter ||
    resolvedDetail.value?.actionBar ||
    resolvedDetail.value?.splitDetail
  )
)

const resolvedTicker = computed<TuffHostTicker | undefined>(
  () => props.item?.render?.ticker ?? props.item?.ticker
)

const headerTitle = computed(
  () => resolvedDetail.value?.title || props.item?.render?.basic?.title || ''
)

const headerSubtitle = computed(() => resolvedDetail.value?.subtitle || '')

const validatedSwatch = computed(() => {
  const swatch = resolvedDetail.value?.swatch
  if (!swatch?.color) return null
  const primary = validateSwatchColor(swatch.color)
  if (!primary.ok) return null
  const secondaryResult = swatch.secondary ? validateSwatchColor(swatch.secondary) : null
  const secondary = secondaryResult?.ok ? secondaryResult.color : null
  return {
    color: primary.color,
    secondary,
    contrast: swatch.contrast || '',
    label: swatch.label || ''
  }
})

const swatchCardStyle = computed((): Record<string, string> => {
  const swatch = validatedSwatch.value
  if (!swatch) return {}
  if (swatch.secondary) {
    return {
      background: `linear-gradient(135deg, ${swatch.color} 0 50%, ${swatch.secondary} 50% 100%)`
    }
  }
  return {
    backgroundColor: swatch.color
  }
})

const svgPreviewState = computed(() => {
  const raw = resolvedDetail.value?.svg
  if (!raw) return null
  const result = sanitizePluginSvg(raw)
  if (!result.ok) {
    return { ok: false as const, reason: result.reason }
  }
  return { ok: true as const, dataUri: result.dataUri }
})

const SAFE_IMAGE_URL_RE =
  /^(?:data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);|tfile:\/\/|https?:\/\/)/i

const safeImageSrc = computed(() => {
  const raw = resolvedDetail.value?.image?.trim()
  if (!raw) return ''
  return SAFE_IMAGE_URL_RE.test(raw) ? raw : ''
})

const metadataRows = computed(() => {
  const list = resolvedDetail.value?.metadata
  if (!Array.isArray(list)) return []
  return list.map((row, index) => {
    const colorResult = row.color ? validateSwatchColor(row.color) : null
    return {
      key: `${row.label}:${index}`,
      label: row.label,
      value: row.value,
      color: colorResult?.ok ? colorResult.color : null,
      copyable: row.copyable === true
    }
  })
})

const copiedKey = ref<string | null>(null)
let copiedResetTimer: ReturnType<typeof setTimeout> | null = null

function clearCopiedTimer(): void {
  if (copiedResetTimer !== null) {
    clearTimeout(copiedResetTimer)
    copiedResetTimer = null
  }
}

onBeforeUnmount(clearCopiedTimer)

async function copyValue(key: string, value: string): Promise<void> {
  if (!value) return
  try {
    if (transport) {
      await transport.send(ClipboardEvents.write, { text: value })
    } else if (hasNavigator() && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
    }
    copiedKey.value = key
    clearCopiedTimer()
    copiedResetTimer = setTimeout(() => {
      copiedKey.value = null
      copiedResetTimer = null
    }, 1500)
  } catch {
    // Keep pane quiet and non-disruptive if clipboard write is denied.
  }
}

function dispatchDeclarativeActionId(actionId: string): void {
  if (!actionId || !props.item || !hasWindow()) return
  window.dispatchEvent(
    new CustomEvent(COREBOX_META_ACTION_EVENT, {
      detail: {
        actionId,
        item: props.item
      }
    })
  )
}

function handleDeclarativeBarAction(action: TuffDeclarativeBarAction): void {
  if (action.actionId) {
    dispatchDeclarativeActionId(action.actionId)
    return
  }
  if (action.kind === 'copy' && action.value) {
    void copyValue(`action:${action.id}`, action.value)
  }
}

function handleDeclarativeTabSelect(payload: {
  tab: TuffDeclarativeTabOption
  filterId: string
}): void {
  if (payload.tab.actionId) {
    dispatchDeclarativeActionId(payload.tab.actionId)
  }
}
</script>

<template>
  <section
    v-if="resolvedDetail"
    class="PluginDetailPane"
    :aria-label="headerTitle || t('corebox.declarative.detailPane')"
  >
    <TxScroll no-padding class="PluginDetailPane-Scroll">
      <div class="PluginDetailPane-Body">
        <header
          v-if="headerTitle || headerSubtitle || resolvedTicker"
          class="PluginDetailPane-Header"
        >
          <div class="PluginDetailPane-Heading">
            <h2 v-if="headerTitle" class="PluginDetailPane-Title">{{ headerTitle }}</h2>
            <p v-if="headerSubtitle" class="PluginDetailPane-Subtitle">{{ headerSubtitle }}</p>
          </div>
          <PluginHostTicker v-if="resolvedTicker" :ticker="resolvedTicker" />
        </header>

        <div v-if="validatedSwatch" class="PluginDetailPane-SwatchCard" data-testid="detail-swatch">
          <div class="PluginDetailPane-SwatchPreview" :style="swatchCardStyle" />
          <div class="PluginDetailPane-SwatchMeta">
            <div class="PluginDetailPane-SwatchInfo">
              <span class="PluginDetailPane-SwatchValue">{{ validatedSwatch.color }}</span>
              <span v-if="validatedSwatch.label" class="PluginDetailPane-SwatchLabel">
                {{ validatedSwatch.label }}
              </span>
            </div>
            <div class="PluginDetailPane-SwatchActions">
              <span
                v-if="validatedSwatch.contrast"
                class="PluginDetailPane-ContrastBadge"
                data-testid="detail-swatch-contrast"
              >
                {{ validatedSwatch.contrast }}
              </span>
              <TxButton
                variant="secondary"
                size="sm"
                data-testid="detail-swatch-copy"
                @mousedown.prevent
                @click="copyValue('swatch', validatedSwatch.color)"
              >
                <i
                  :class="copiedKey === 'swatch' ? 'i-ri-check-line' : 'i-ri-file-copy-line'"
                  aria-hidden="true"
                />
                <span>
                  {{
                    copiedKey === 'swatch'
                      ? t('corebox.declarative.copied')
                      : t('corebox.declarative.copy')
                  }}
                </span>
              </TxButton>
            </div>
          </div>
        </div>

        <div v-if="svgPreviewState" class="PluginDetailPane-SvgStage" data-testid="detail-svg">
          <img
            v-if="svgPreviewState.ok"
            class="PluginDetailPane-SvgImg"
            :src="svgPreviewState.dataUri"
            :alt="headerTitle || t('corebox.declarative.svgPreviewAlt')"
          />
          <p v-else class="PluginDetailPane-SvgBlocked" role="status">
            {{ t('corebox.declarative.svgBlocked') }}
          </p>
        </div>

        <div v-if="safeImageSrc" class="PluginDetailPane-ImageStage">
          <img
            class="PluginDetailPane-Image"
            :src="safeImageSrc"
            :alt="headerTitle || t('corebox.declarative.imagePreviewAlt')"
          />
        </div>

        <div
          v-if="resolvedDetail.markdown"
          class="PluginDetailPane-Markdown"
          data-testid="detail-markdown"
        >
          <TxMarkdownView :content="resolvedDetail.markdown" :sanitize="true" />
        </div>

        <div v-if="resolvedDetail.code" class="PluginDetailPane-CodeCard" data-testid="detail-code">
          <div class="PluginDetailPane-CodeHeader">
            <span class="PluginDetailPane-CodeLang">
              {{ resolvedDetail.code.language || 'text' }}
            </span>
            <TxButton
              variant="ghost"
              size="sm"
              data-testid="detail-code-copy"
              @mousedown.prevent
              @click="copyValue('code', resolvedDetail.code.content)"
            >
              <i
                :class="copiedKey === 'code' ? 'i-ri-check-line' : 'i-ri-file-copy-line'"
                aria-hidden="true"
              />
              <span>
                {{
                  copiedKey === 'code'
                    ? t('corebox.declarative.copied')
                    : t('corebox.declarative.copy')
                }}
              </span>
            </TxButton>
          </div>
          <pre class="PluginDetailPane-CodePre"><code>{{ resolvedDetail.code.content }}</code></pre>
        </div>

        <DeclarativeViewHost
          v-if="hasExtendedDeclarative && resolvedDetail"
          :detail="resolvedDetail"
          :copied-key="copiedKey"
          @copy="copyValue($event.key, $event.value)"
          @action="handleDeclarativeBarAction"
          @tab-select="handleDeclarativeTabSelect"
        />

        <dl
          v-if="metadataRows.length"
          class="PluginDetailPane-Metadata"
          data-testid="detail-metadata"
        >
          <div v-for="row in metadataRows" :key="row.key" class="PluginDetailPane-MetaRow">
            <dt class="PluginDetailPane-MetaLabel">{{ row.label }}</dt>
            <dd class="PluginDetailPane-MetaValue">
              <span
                v-if="row.color"
                class="PluginDetailPane-MetaDot"
                :style="{ backgroundColor: row.color }"
                aria-hidden="true"
              />
              <button
                v-if="row.copyable"
                type="button"
                class="PluginDetailPane-MetaCopyChip"
                :class="{ 'is-copied': copiedKey === row.key }"
                :data-meta-label="row.label"
                @mousedown.prevent
                @click="copyValue(row.key, row.value)"
              >
                <span class="PluginDetailPane-MetaText">{{ row.value }}</span>
                <i
                  :class="copiedKey === row.key ? 'i-ri-check-line' : 'i-ri-file-copy-line'"
                  aria-hidden="true"
                />
              </button>
              <span v-else class="PluginDetailPane-MetaText">{{ row.value }}</span>
            </dd>
          </div>
        </dl>
      </div>
    </TxScroll>
  </section>
</template>

<style scoped lang="scss">
.PluginDetailPane {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--tx-bg-color);
  color: var(--tx-text-color-primary);
}

.PluginDetailPane-Scroll {
  flex: 1 1 auto;
  min-height: 0;
}

.PluginDetailPane-Body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 18px;
}

.PluginDetailPane-Header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
}

.PluginDetailPane-Heading {
  min-width: 0;
  flex: 1 1 auto;
}

.PluginDetailPane-Title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--tx-text-color-primary);
  overflow-wrap: anywhere;
}

.PluginDetailPane-Subtitle {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--tx-text-color-secondary);
  overflow-wrap: anywhere;
}

.PluginDetailPane-SwatchCard {
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  overflow: hidden;
  background: var(--tx-fill-color-lighter);
}

.PluginDetailPane-SwatchPreview {
  height: 108px;
  width: 100%;
  box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--tx-text-color-primary) 10%, transparent);
}

.PluginDetailPane-SwatchMeta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  background: var(--tx-bg-color);
}

.PluginDetailPane-SwatchInfo {
  display: flex;
  flex: 1 1 110px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.PluginDetailPane-SwatchValue {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.PluginDetailPane-SwatchLabel {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.PluginDetailPane-SwatchActions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}

.PluginDetailPane-ContrastBadge {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-regular);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
}

.PluginDetailPane-SvgStage,
.PluginDetailPane-ImageStage {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 112px;
  padding: 14px;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  background: var(--tx-fill-color-lighter);
}

.PluginDetailPane-SvgImg {
  display: block;
  min-width: 56px;
  min-height: 56px;
  max-width: 100%;
  max-height: 148px;
  object-fit: contain;
}

.PluginDetailPane-SvgBlocked {
  margin: 0;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.PluginDetailPane-Image {
  display: block;
  max-width: 100%;
  max-height: 180px;
  border-radius: 6px;
  object-fit: contain;
}

.PluginDetailPane-Markdown {
  max-width: 100%;
  min-width: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--tx-text-color-regular);

  :deep(.tx-markdown-view) {
    font-size: 13px;
    line-height: 1.55;
  }

  :deep(.markdown-body) {
    min-width: 0;
    overflow-wrap: break-word;

    > :first-child {
      margin-top: 0;
    }

    > :last-child {
      margin-bottom: 0;
    }

    h1 {
      font-size: 16px;
      margin: 10px 0 6px;
    }

    h2 {
      font-size: 14px;
      margin: 10px 0 6px;
    }

    h3,
    h4 {
      font-size: 13px;
      margin: 10px 0 6px;
    }

    pre {
      padding: 10px 12px;
      margin: 8px 0;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;

      code {
        font-size: 12px;
        line-height: 1.5;
      }
    }

    table {
      display: block;
      width: max-content;
      max-width: 100%;
      overflow-x: auto;
      margin: 10px 0;
      font-size: 12px;

      th,
      td {
        padding: 6px 8px;
        vertical-align: top;
      }

      th {
        white-space: nowrap;
      }

      td {
        font-variant-numeric: tabular-nums;

        code {
          white-space: nowrap;
        }
      }
    }
  }
}

.PluginDetailPane-CodeCard {
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  overflow: hidden;
  background: var(--tx-fill-color-lighter);
}

.PluginDetailPane-CodeHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color);
}

.PluginDetailPane-CodeLang {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  color: var(--tx-text-color-secondary);
}

.PluginDetailPane-CodePre {
  margin: 0;
  padding: 10px 12px;
  overflow-x: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  line-height: 1.55;
  color: var(--tx-text-color-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.PluginDetailPane-Metadata {
  margin: 0;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  overflow: hidden;
  background: var(--tx-bg-color);
}

.PluginDetailPane-MetaRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;

  & + & {
    border-top: 1px solid var(--tx-border-color-lighter);
  }
}

.PluginDetailPane-MetaLabel {
  flex: 0 0 auto;
  max-width: 42%;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.PluginDetailPane-MetaValue {
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
  font-size: 12px;
  color: var(--tx-text-color-primary);
}

.PluginDetailPane-MetaDot {
  width: 10px;
  height: 10px;
  border-radius: 9999px;
  flex: none;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-text-color-primary) 16%, transparent);
}

.PluginDetailPane-MetaText {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}

.PluginDetailPane-MetaCopyChip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;

  &:hover {
    border-color: var(--tx-border-color);
    background: var(--tx-fill-color-light);
  }

  &.is-copied {
    border-color: color-mix(in srgb, var(--tx-color-success) 45%, var(--tx-border-color-lighter));
    color: var(--tx-color-success);
  }

  i {
    flex: none;
    font-size: 12px;
    color: var(--tx-text-color-secondary);
  }

  &.is-copied i {
    color: var(--tx-color-success);
  }
}
</style>
