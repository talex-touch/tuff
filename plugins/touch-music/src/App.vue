<script setup>
import IndexImages from '@comp/display/IndexImages.vue'
import PlayStation from '@comp/display/PlayStation.vue'
import { getMusicApiBaseUrl, hydrateMusicApiBaseUrlFromPreferences, openMusicPreferences } from '@modules/axios'
import { onMounted, ref } from 'vue'
import Header from './components/music/layout/Header.vue'
// import Footer from './components/music/layout/Footer.vue'

const apiBaseUrl = ref(getMusicApiBaseUrl())
const checkingPrefs = ref(!apiBaseUrl.value)

onMounted(async () => {
  if (!apiBaseUrl.value) {
    try {
      apiBaseUrl.value = await hydrateMusicApiBaseUrlFromPreferences()
    }
    catch {
      apiBaseUrl.value = ''
    }
    finally {
      checkingPrefs.value = false
    }
  }
})

async function handleOpenPreferences() {
  await openMusicPreferences()
}
</script>

<template>
  <div v-if="!checkingPrefs && !apiBaseUrl" class="TouchMusic-SetupCard">
    <div class="TouchMusic-SetupInner">
      <h2>需要配置音乐 API 服务地址</h2>
      <p>
        Touch Music 需要连接您自建的 NetEase 兼容音乐 API（支持 https:// 或本机 http://localhost）。
      </p>
      <code>https://your-music-api.example.com</code>
      <button type="button" class="TouchMusic-SetupButton" @click="handleOpenPreferences">
        前往配置 API 地址
      </button>
    </div>
  </div>
  <TxScroll v-else>
    <div class="App-Wrapper">
      <div class="TouchMusic-Main">
        <p class="TouchMusic-Title">
          Home
        </p>

        <IndexImages />

        <p class="TouchMusic-Title">
          Trending List
        </p>
        <div class="TouchMusic-ListContent" />
      </div>

      <div class="TouchMusic-Sidebar">
        <Header />

        <PlayStation />
      </div>
    </div>

    <!-- <Footer></Footer> -->
  </TxScroll>
</template>

<style lang="scss" scoped>
.TouchMusic-Sidebar {
  position: relative;
  padding-bottom: 10px;
  display: flex;

  flex-direction: column;
  gap: 10px;

  width: 35%;
  height: 100%;

  flex-shrink: 0;

  overflow: hidden;
  box-sizing: border-box;
  border-radius: 18px 0 0 18px;
  background-color: var(--tx-fill-color-light);
}

.TouchMusic-Main {
  .TouchMusic-Title {
    font-size: 24px;
    font-weight: 600;
  }
  position: relative;
  padding: 0 20px;

  flex: 1;
  height: 100%;

  box-sizing: border-box;
}

.App-Container {
  :deep(.tx-scroll__content) {
    height: 100%;
  }
  width: 100%;
}

.App-Wrapper {
  position: relative;
  display: flex;

  height: 100vh;
  width: 100%;

  justify-content: space-between;
  align-items: center;

  box-sizing: border-box;
  background-color: var(--tx-fill-color-lighter);
}

.TouchMusic-SetupCard {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding: 24px;
  box-sizing: border-box;
}

.TouchMusic-SetupInner {
  max-width: 440px;
  padding: 24px;
  border-radius: 12px;
  border: 1px solid var(--tx-border-color, rgba(128, 128, 128, 0.25));
  background: var(--tx-bg-color-overlay, var(--tx-fill-color-light));
  display: flex;
  flex-direction: column;
  gap: 12px;

  h2 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }

  p {
    margin: 0;
    font-size: 13px;
    line-height: 1.6;
    opacity: 0.85;
  }

  code {
    padding: 8px 10px;
    border-radius: 6px;
    font-size: 12px;
    background: var(--tx-fill-color-darker, rgba(128, 128, 128, 0.12));
  }
}

.TouchMusic-SetupButton {
  align-self: flex-start;
  padding: 8px 16px;
  border: 0;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  color: #fff;
  background: var(--tx-color-primary, #2563eb);
}
</style>
