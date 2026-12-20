/// <reference types="vite/client" />

declare const __TUFF_MOBILE_VERSION__: string
declare const __TUFF_MOBILE_BUILD__: string
declare const __TUFF_MOBILE_CHANNEL__: string

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}
