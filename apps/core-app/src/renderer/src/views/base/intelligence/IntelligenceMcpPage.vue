<script lang="ts" name="IntelligenceMcpPage" setup>
import { useI18n } from 'vue-i18n'
import SettingsPage from '~/components/settings/SettingsPage.vue'
import SettingA2aHost from '../settings/SettingA2aHost.vue'
import SettingMcpHost from '../settings/SettingMcpHost.vue'
import SettingMcpServers from '../settings/SettingMcpServers.vue'
import SettingRemoteCompanion from '../settings/SettingRemoteCompanion.vue'

/**
 * Outbound and inbound agent interoperability on one page: the MCP servers Tuff connects to, Tuff
 * as a local MCP server, Tuff as a local A2A (Agent2Agent) host for external personal agents, and
 * Tuff Mobile Companion pairing for encrypted remote session continuity.
 * Each section reads its own source, so a failure in one never blanks the others.
 *
 * The servers section owns the page's title row (`InsightsHeader`), the way the voice and audit
 * pages do, so the page frame carries no title of its own.
 */
const { t } = useI18n()
</script>

<template>
  <SettingsPage>
    <SettingMcpServers :title="t('settingsIntelligenceHub.mcp')" />
    <SettingMcpHost />
    <SettingA2aHost />
    <SettingRemoteCompanion />
  </SettingsPage>
</template>
