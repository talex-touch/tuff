<script lang="ts" name="HomeWorktreeBadge" setup>
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * Compact Git worktree / branch isolation chip displayed on orchestrated sessions and whiteboard
 * branch claims. Uses `--tx-*` semantic tokens only.
 */
const props = withDefaults(
  defineProps<{
    branch?: string | null
    worktreePath?: string | null
    worktreeId?: string | null
    compact?: boolean
  }>(),
  {
    branch: null,
    worktreePath: null,
    worktreeId: null,
    compact: false
  }
)

const { t } = useI18n()

const displayLabel = computed(() => {
  const cleanBranch = props.branch?.trim()
  if (cleanBranch) return cleanBranch
  if (props.worktreePath?.trim() || props.worktreeId?.trim()) {
    return t('home.orchestration.worktree.fallback')
  }
  return ''
})

const tooltipText = computed(() => {
  const parts: string[] = []
  if (props.branch?.trim()) parts.push(props.branch.trim())
  if (props.worktreePath?.trim()) parts.push(props.worktreePath.trim())
  return parts.join(' · ')
})
</script>

<template>
  <TxTag
    v-if="displayLabel"
    class="HomeWorktreeBadge"
    :class="{ 'is-compact': compact }"
    data-testid="home-worktree-badge"
    size="sm"
    variant="soft"
    color="var(--tx-color-info)"
    icon="i-ri-git-branch-line"
    :label="displayLabel"
    :title="tooltipText || undefined"
    :aria-label="t('home.orchestration.worktree.branchAria', { branch: displayLabel })"
  />
</template>

<style lang="scss" scoped>
.HomeWorktreeBadge {
  max-width: 100%;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9em;

  &.is-compact {
    max-width: 160px;
  }

  :deep(.tx-tag__label) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
