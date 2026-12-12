<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import TuffBrandLogo from '@/components/auth/TuffBrandLogo.vue'

const { t } = useI18n()
const router = useRouter()
</script>

<template>
  <div class="NotFoundView">
    <TuffBrandLogo :size="44" />
    <h1 class="NotFoundView-Title">
      {{ t('common.notFoundTitle') }}
    </h1>
    <p class="NotFoundView-Desc">
      {{ t('common.notFoundDesc') }}
    </p>
    <button type="button" class="NotFoundView-Btn" @click="router.push('/dashboard')">
      {{ t('app.backToDashboard') }}
    </button>
  </div>
</template>

<style scoped>
.NotFoundView {
  width: 100%;
  max-width: 420px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  text-align: center;
  margin-bottom: 4rem;
}

.NotFoundView-Title {
  margin: 4px 0 0;
  font-size: 28px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: #fff;
}

.NotFoundView-Desc {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.62);
}

.NotFoundView-Btn {
  margin-top: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 180px;
  min-height: 44px;
  padding: 0 22px;
  border: 1px solid rgba(255, 255, 255, 0.92);
  border-radius: 12px;
  background: #fff;
  color: #09090b;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.16s ease;
}

.NotFoundView-Btn:hover {
  background: rgba(255, 255, 255, 0.9);
}
</style>
