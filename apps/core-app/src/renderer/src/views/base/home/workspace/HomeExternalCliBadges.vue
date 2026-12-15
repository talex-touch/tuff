<script lang="ts" name="HomeExternalCliBadges" setup>
import { useI18n } from 'vue-i18n'

defineProps<{
  channelLabel?: string
  modeLabel?: string
}>()

const { t } = useI18n()
</script>

<template>
  <span
    v-if="channelLabel"
    class="HomePage-CliChannelBadge"
    data-testid="external-cli-channel-badge"
    :title="`${t('home.externalCli.channel')}: ${channelLabel}`"
  >
    {{ channelLabel }}
  </span>
  <span
    v-if="modeLabel"
    class="HomePage-CliModeBadge"
    data-testid="external-cli-mode-badge"
    :title="`${t('home.externalCli.mode')}: ${modeLabel}`"
  >
    {{ modeLabel }}
  </span>
</template>

<style lang="scss" scoped>
.HomePage-CliChannelBadge,
.HomePage-CliModeBadge {
  display: inline-flex;
  flex: none;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--shell-radius-sm);
  font-size: var(--shell-fs-caption);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  pointer-events: auto;
}

.HomePage-CliChannelBadge {
  background: var(--shell-primary-soft);
  color: var(--shell-primary);
}

.HomePage-CliModeBadge {
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
}
</style>
