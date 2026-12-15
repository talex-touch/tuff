<script lang="ts" name="HomeSlashCommandMenu" setup>
import type { WorkspaceExternalCliCommand } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { useI18n } from 'vue-i18n'

defineProps<{
  commands: readonly WorkspaceExternalCliCommand[]
  activeIndex: number
}>()

const emit = defineEmits<{
  (event: 'select', command: WorkspaceExternalCliCommand): void
}>()

const { t } = useI18n()
</script>

<template>
  <div
    v-if="commands.length > 0"
    class="HomePage-SlashCommands"
    role="listbox"
    data-testid="external-cli-slash-commands"
    :aria-label="t('home.externalCli.slashCommands')"
  >
    <button
      v-for="(command, index) in commands"
      :key="command.name"
      class="HomePage-SlashCommandItem"
      :class="{ 'is-active': index === activeIndex }"
      type="button"
      role="option"
      :aria-selected="index === activeIndex"
      @click="emit('select', command)"
    >
      <span class="HomePage-SlashCommandName"> /{{ command.name.replace(/^\/+/, '') }} </span>
      <span v-if="command.inputHint" class="HomePage-SlashCommandHint">
        {{ command.inputHint }}
      </span>
      <span v-if="command.description" class="HomePage-SlashCommandDesc">
        {{ command.description }}
      </span>
    </button>
  </div>
</template>

<style lang="scss" scoped>
.HomePage-SlashCommands {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: var(--home-chat-lane-width);
  max-height: 200px;
  margin-bottom: 6px;
  padding: 6px;
  overflow-y: auto;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
  box-shadow: 0 8px 24px var(--shell-shadow);
  box-sizing: border-box;
  pointer-events: auto;
}

.HomePage-SlashCommandItem {
  display: flex;
  gap: 8px;
  align-items: baseline;
  min-width: 0;
  padding: 6px 8px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-primary);
  text-align: left;
  font-family: inherit;
  font-size: var(--shell-fs-sm);
  cursor: pointer;

  &:hover,
  &.is-active {
    background: var(--shell-surface-2);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-primary);
    outline-offset: -2px;
  }
}

.HomePage-SlashCommandName {
  flex: none;
  color: var(--shell-primary);
  font-family: var(--shell-font-mono, monospace);
  font-weight: 600;
}

.HomePage-SlashCommandHint {
  flex: none;
  padding: 1px 5px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface);
  color: var(--shell-text-muted);
  font-family: var(--shell-font-mono, monospace);
  font-size: var(--shell-fs-caption);
}

.HomePage-SlashCommandDesc {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
