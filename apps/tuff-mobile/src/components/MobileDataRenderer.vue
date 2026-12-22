<script setup lang="ts">
import type { OiuCardPayload } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  card: OiuCardPayload
}>()

const emit = defineEmits<{
  action: [payload: { cardId: string, action: string, payload: Record<string, unknown>, sideEffect?: boolean }]
}>()

const { t } = useI18n()

// Chart rendering data (zero-heavy-peer pure SVG bar/line chart — L089)
const chartSeries = computed(() => {
  const raw = Array.isArray(props.card.spec.data)
    ? props.card.spec.data
    : Array.isArray(props.card.spec.points)
      ? props.card.spec.points
      : []
  return raw
    .map((item, idx) => {
      if (typeof item === 'number')
        return { label: String(idx + 1), value: item }
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>
        return {
          label: String(obj.label ?? obj.x ?? obj.name ?? idx + 1),
          value: Number(obj.value ?? obj.y ?? 0),
        }
      }
      return { label: String(idx + 1), value: 0 }
    })
    .filter(p => Number.isFinite(p.value))
})

const selectedChartIdx = ref<number>(0)
const chartMax = computed(() => Math.max(1, ...chartSeries.value.map(p => Math.abs(p.value))))
const chartType = computed(() => String(props.card.spec.chartType ?? props.card.spec.type ?? 'bar').toLowerCase())

const linePointsAttr = computed(() => {
  const pts = chartSeries.value
  if (pts.length === 0)
    return ''
  const w = 300
  const h = 110
  const step = pts.length > 1 ? w / (pts.length - 1) : w
  return pts
    .map((p, idx) => {
      const x = Math.round(idx * step)
      const y = Math.round(h - (Math.max(0, p.value) / chartMax.value) * (h - 16) - 8)
      return `${x},${y}`
    })
    .join(' ')
})

// Responsive Table rendering data
const tableMode = ref<'cards' | 'scroll'>('cards')
const tableColumns = computed<string[]>(() => {
  if (Array.isArray(props.card.spec.columns))
    return props.card.spec.columns.map(c => (typeof c === 'string' ? c : String((c as Record<string, unknown>).label ?? (c as Record<string, unknown>).key ?? '')))
  const rows = Array.isArray(props.card.spec.rows) ? props.card.spec.rows : []
  const first = rows[0]
  return first && typeof first === 'object' ? Object.keys(first as Record<string, unknown>) : []
})

const tableRows = computed<Array<Record<string, unknown>>>(() => {
  const rows = Array.isArray(props.card.spec.rows) ? props.card.spec.rows : []
  return rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
})

// Interactive Touch Form rendering data
interface FormFieldSpec {
  name: string
  label: string
  type: 'text' | 'number' | 'select' | 'toggle'
  placeholder?: string
  options?: string[]
}

const formFields = computed<FormFieldSpec[]>(() => {
  const raw = Array.isArray(props.card.spec.fields) ? props.card.spec.fields : []
  return raw
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object' && typeof (f as Record<string, unknown>).name === 'string'))
    .map(f => ({
      name: String(f.name),
      label: String(f.label ?? f.name),
      type: (f.type === 'number' || f.type === 'select' || f.type === 'toggle' ? f.type : 'text') as FormFieldSpec['type'],
      ...(typeof f.placeholder === 'string' ? { placeholder: f.placeholder } : {}),
      ...(Array.isArray(f.options) ? { options: f.options.map(String) } : {}),
    }))
})

const formValues = ref<Record<string, unknown>>({ ...(props.card.state ?? {}) })

function submitForm(): void {
  emit('action', {
    cardId: props.card.id,
    action: String(props.card.spec.submitAction ?? 'form_submit'),
    payload: { ...formValues.value },
    sideEffect: Boolean(props.card.spec.sideEffect),
  })
}
</script>

<template>
  <div class="space-y-3" data-testid="mobile-data-renderer" data-no-edge-swipe="true">
    <!-- 1. Pure SVG Touch Chart (zero echarts / three / mermaid leakage) -->
    <div v-if="card.kind === 'chart'" class="space-y-2.5" data-testid="mobile-svg-chart">
      <div class="flex items-center justify-between text-xs">
        <span class="text-tx-subtle">{{ chartSeries[selectedChartIdx]?.label || '-' }}</span>
        <TxTag
          v-if="chartSeries[selectedChartIdx]"
          :label="String(chartSeries[selectedChartIdx]!.value)"
          variant="soft"
          size="sm"
          pill
          color="var(--tx-color-primary)"
        />
      </div>

      <svg
        v-if="chartType === 'line' || chartType === 'area'"
        viewBox="0 0 300 120"
        class="w-full h-[120px] overflow-visible"
        role="img"
        :aria-label="card.title || 'Chart'"
      >
        <polyline
          fill="none"
          stroke="var(--tx-color-primary)"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          :points="linePointsAttr"
        />
      </svg>

      <div v-else class="flex items-end gap-1.5 h-[120px] pt-2">
        <button
          v-for="(pt, idx) in chartSeries"
          :key="`${pt.label}-${idx}`"
          type="button"
          class="flex-1 min-w-[24px] h-full flex flex-col justify-end items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
          @click="selectedChartIdx = idx"
        >
          <span
            class="w-full rounded-t-md transition-all"
            :style="{
              height: `${Math.max(8, Math.round((Math.abs(pt.value) / chartMax) * 92))}px`,
              backgroundColor: idx === selectedChartIdx ? 'var(--tx-color-primary)' : 'var(--tx-fill-color-light)',
            }"
          />
          <span class="text-[10px] font-mono text-tx-subtle truncate max-w-full">{{ pt.label }}</span>
        </button>
      </div>
    </div>

    <!-- 2. Responsive Table (Card-Stack vs Sticky Horizontal Scroll) -->
    <div v-else-if="card.kind === 'table'" class="space-y-2" data-testid="mobile-responsive-table">
      <div class="flex justify-end">
        <button
          type="button"
          class="min-h-[36px] px-2.5 rounded-lg bg-tx-recessed border-0 text-[11px] text-tx-regular cursor-pointer"
          @click="tableMode = tableMode === 'cards' ? 'scroll' : 'cards'"
        >
          {{ tableMode === 'cards' ? t('oiu.tableScrollView') : t('oiu.tableCardView') }}
        </button>
      </div>

      <div v-if="tableMode === 'cards'" class="space-y-2">
        <article
          v-for="(row, rIdx) in tableRows"
          :key="rIdx"
          class="tm-surface-recessed px-3 py-2 space-y-1 text-xs"
        >
          <div
            v-for="col in tableColumns"
            :key="col"
            class="flex items-center justify-between gap-2"
          >
            <span class="text-tx-subtle shrink-0">{{ col }}</span>
            <span class="text-tx-primary font-medium truncate text-right">{{ row[col] ?? '-' }}</span>
          </div>
        </article>
      </div>

      <div v-else class="overflow-x-auto rounded-xl ring-tx-line">
        <table class="w-full border-collapse text-xs">
          <thead>
            <tr class="bg-tx-recessed">
              <th
                v-for="col in tableColumns"
                :key="col"
                class="px-2.5 py-2 text-left font-semibold text-tx-subtle whitespace-nowrap"
              >
                {{ col }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, rIdx) in tableRows" :key="rIdx" class="border-t border-tx-subtle">
              <td
                v-for="col in tableColumns"
                :key="col"
                class="px-2.5 py-2 text-tx-primary whitespace-nowrap"
              >
                {{ row[col] ?? '-' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 3. Touch-Friendly 44px Interactive Form -->
    <form
      v-else-if="card.kind === 'form'"
      class="space-y-3"
      data-testid="mobile-oiu-form"
      @submit.prevent="submitForm"
    >
      <div v-for="field in formFields" :key="field.name" class="space-y-1">
        <label class="block text-xs font-medium text-tx-subtle">{{ field.label }}</label>
        <select
          v-if="field.type === 'select'"
          :value="String(formValues[field.name] ?? field.options?.[0] ?? '')"
          class="w-full min-h-[44px] rounded-xl bg-tx-recessed ring-tx-line border-0 px-3 text-sm text-tx-primary"
          @change="formValues[field.name] = ($event.target as HTMLSelectElement).value"
        >
          <option v-for="opt in field.options ?? []" :key="opt" :value="opt">
            {{ opt }}
          </option>
        </select>
        <button
          v-else-if="field.type === 'toggle'"
          type="button"
          class="min-h-[44px] px-3.5 rounded-xl border-0 text-xs font-medium cursor-pointer"
          :class="formValues[field.name] ? 'bg-tx-primary-soft text-tx-brand ring-tx-line' : 'bg-tx-recessed text-tx-subtle'"
          @click="formValues[field.name] = !formValues[field.name]"
        >
          {{ formValues[field.name] ? t('oiu.enabled') : t('oiu.disabled') }}
        </button>
        <input
          v-else
          :type="field.type === 'number' ? 'number' : 'text'"
          :value="String(formValues[field.name] ?? '')"
          :placeholder="field.placeholder || ''"
          class="w-full min-h-[44px] rounded-xl bg-tx-recessed ring-tx-line border-0 px-3 text-[16px] text-tx-primary outline-none"
          @input="formValues[field.name] = ($event.target as HTMLInputElement).value"
        >
      </div>
      <TxButton variant="primary" size="md" block data-testid="mobile-oiu-form-submit" @click="submitForm">
        {{ String(card.spec.submitLabel || t('oiu.submitAction')) }}
      </TxButton>
    </form>
  </div>
</template>
