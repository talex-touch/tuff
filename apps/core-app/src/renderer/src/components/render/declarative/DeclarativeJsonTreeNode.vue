<script setup lang="ts">
import type { SafeJsonTreeNode } from '@talex-touch/utils/core-box'
import { computed, ref, watch } from 'vue'

defineOptions({ name: 'DeclarativeJsonTreeNode' })

const props = withDefaults(
  defineProps<{
    node: SafeJsonTreeNode
    depth?: number
    expandSignal?: number
    collapseSignal?: number
  }>(),
  {
    depth: 0,
    expandSignal: 0,
    collapseSignal: 0
  }
)

const emit = defineEmits<{
  (event: 'copy', payload: { key: string; value: string }): void
}>()

const isBranch = computed(
  () =>
    (props.node.kind === 'object' || props.node.kind === 'array') &&
    Array.isArray(props.node.children) &&
    props.node.children.length > 0
)

const expanded = ref(props.depth < 2)

watch(
  () => props.expandSignal,
  (next, prev) => {
    if (next !== prev && next > 0 && isBranch.value) {
      expanded.value = true
    }
  }
)

watch(
  () => props.collapseSignal,
  (next, prev) => {
    if (next !== prev && next > 0 && isBranch.value) {
      expanded.value = props.depth === 0
    }
  }
)

function toggleExpand(): void {
  if (!isBranch.value) return
  expanded.value = !expanded.value
}

function handleBranchKeydown(event: KeyboardEvent): void {
  if (!isBranch.value) return
  if (event.key === 'ArrowRight' && !expanded.value) {
    event.preventDefault()
    expanded.value = true
  } else if (event.key === 'ArrowLeft' && expanded.value) {
    event.preventDefault()
    expanded.value = false
  }
}

function handleLeafCopy(): void {
  if (props.node.rawValue === undefined) return
  emit('copy', { key: `json:${props.node.path}`, value: props.node.rawValue })
}
</script>

<template>
  <li
    class="DeclarativeJsonTree-Node"
    role="treeitem"
    :aria-expanded="isBranch ? expanded : undefined"
  >
    <div class="DeclarativeJsonTree-Row">
      <button
        v-if="isBranch"
        type="button"
        class="DeclarativeJsonTree-Toggle"
        :data-json-path="node.path"
        :aria-label="node.key ? `${node.key} ${node.preview}` : node.preview"
        @mousedown.prevent
        @click="toggleExpand"
        @keydown="handleBranchKeydown"
      >
        <span class="DeclarativeJsonTree-Chevron" aria-hidden="true">
          <i :class="expanded ? 'i-ri-arrow-down-s-line' : 'i-ri-arrow-right-s-line'" />
        </span>
        <span v-if="node.key !== undefined" class="DeclarativeJsonTree-Key">{{ node.key }}</span>
        <span v-if="node.key !== undefined" class="DeclarativeJsonTree-Colon">:</span>
        <span class="DeclarativeJsonTree-Meta">{{ node.preview }}</span>
      </button>

      <button
        v-else
        type="button"
        class="DeclarativeJsonTree-Leaf"
        :data-json-path="node.path"
        :title="node.path"
        @mousedown.prevent
        @click="handleLeafCopy"
      >
        <span class="DeclarativeJsonTree-LeafSpacer" aria-hidden="true" />
        <span v-if="node.key !== undefined" class="DeclarativeJsonTree-Key">{{ node.key }}</span>
        <span v-if="node.key !== undefined" class="DeclarativeJsonTree-Colon">:</span>
        <span class="DeclarativeJsonTree-Value" :class="`is-${node.kind}`">{{ node.preview }}</span>
      </button>
    </div>

    <ul v-if="isBranch && expanded" class="DeclarativeJsonTree-Children" role="group">
      <DeclarativeJsonTreeNode
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :expand-signal="expandSignal"
        :collapse-signal="collapseSignal"
        @copy="emit('copy', $event)"
      />
      <li v-if="node.truncated" class="DeclarativeJsonTree-Truncated">…</li>
    </ul>
  </li>
</template>

<style scoped lang="scss">
.DeclarativeJsonTree-Node {
  list-style: none;
  margin: 0;
  padding: 0;
}

.DeclarativeJsonTree-Row {
  display: flex;
  align-items: center;
  min-width: 0;
}

.DeclarativeJsonTree-Toggle,
.DeclarativeJsonTree-Leaf {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  width: 100%;
  min-width: 0;
  padding: 2px 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--tx-text-color-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color-light);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: -1px;
  }
}

.DeclarativeJsonTree-Chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex: none;
  color: var(--tx-text-color-secondary);
}

.DeclarativeJsonTree-LeafSpacer {
  display: inline-block;
  width: 14px;
  flex: none;
}

.DeclarativeJsonTree-Key {
  color: var(--tx-color-primary);
  font-weight: 500;
  flex: none;
}

.DeclarativeJsonTree-Colon {
  color: var(--tx-text-color-secondary);
  flex: none;
}

.DeclarativeJsonTree-Meta {
  color: var(--tx-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.DeclarativeJsonTree-Value {
  min-width: 0;
  overflow-wrap: anywhere;

  &.is-string {
    color: var(--tx-color-success);
  }

  &.is-number {
    color: var(--tx-color-warning);
    font-variant-numeric: tabular-nums;
  }

  &.is-boolean {
    color: var(--tx-color-info);
    font-weight: 500;
  }

  &.is-null {
    color: var(--tx-text-color-secondary);
    font-style: italic;
  }
}

.DeclarativeJsonTree-Children {
  margin: 0 0 0 14px;
  padding: 0 0 0 8px;
  border-left: 1px solid var(--tx-border-color-lighter);
}

.DeclarativeJsonTree-Truncated {
  list-style: none;
  padding: 2px 6px;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}
</style>
