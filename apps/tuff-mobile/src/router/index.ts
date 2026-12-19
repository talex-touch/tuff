import { createRouter, createWebHistory } from 'vue-router'
import InboxView from '@/views/InboxView.vue'
import PairingView from '@/views/PairingView.vue'
import SessionStreamView from '@/views/SessionStreamView.vue'

export function createMobileRouter() {
  return createRouter({
    history: createWebHistory(),
    routes: [
      {
        path: '/',
        redirect: '/pair',
      },
      {
        path: '/pair',
        name: 'pair',
        component: PairingView,
      },
      {
        path: '/session/:id?',
        name: 'session',
        component: SessionStreamView,
      },
      {
        path: '/inbox',
        name: 'inbox',
        component: InboxView,
      },
      {
        path: '/:pathMatch(.*)*',
        redirect: '/pair',
      },
    ],
  })
}
