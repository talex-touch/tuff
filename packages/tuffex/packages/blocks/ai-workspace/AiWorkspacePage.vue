<script setup lang="ts">
import type { TxSelectOption } from '@talex-touch/tuffex'
import { computed, ref } from 'vue'
import {
  TxButton,
  TxCard,
  TxEmptyState,
  TxField,
  TxGrid,
  TxInput,
  TxPageHeader,
  TxPageShell,
  TxSection,
  TxSelect,
  TxTag,
} from '@talex-touch/tuffex'

export interface WorkspaceThread {
  id: string
  title: string
  updatedAt?: string
  model?: string
}

export interface WorkspaceMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp?: string
}

export interface AiWorkspacePageProps {
  title?: string
  description?: string
  threads?: WorkspaceThread[]
  activeThreadId?: string
  messages?: WorkspaceMessage[]
  streaming?: boolean
  model?: string
  modelOptions?: TxSelectOption[]
  starterPrompts?: string[]
  contextSummary?: string
}

const props = withDefaults(defineProps<AiWorkspacePageProps>(), {
  title: 'AI Workspace',
  description: 'Run prompts, inspect tool context, and compare responses across sessions.',
  threads: () => [],
  activeThreadId: '',
  messages: () => [],
  streaming: false,
  model: 'default',
  modelOptions: () => [
    { label: 'Balanced (Default)', value: 'default' },
    { label: 'Fast', value: 'fast' },
    { label: 'Reasoning', value: 'reasoning' },
  ],
  starterPrompts: () => [
    'Summarize the open tasks and highlight blockers',
    'Draft a migration checklist for our design tokens',
    'Review the latest error traces and suggest fixes',
  ],
  contextSummary: 'Attach files or connect tools via the #aside slot to inspect live context.',
})

const emit = defineEmits<{
  'update:activeThreadId': [id: string]
  'update:model': [model: string]
  'newThread': []
  'send': [payload: { text: string, model: string }]
  'stop': []
}>()

const promptDraft = ref('')

const canSend = computed(() =>
  !props.streaming && promptDraft.value.trim().length > 0,
)

function handleSelectThread(id: string) {
  emit('update:activeThreadId', id)
}

function handleModelChange(value: string | number | Array<string | number>) {
  if (typeof value === 'string')
    emit('update:model', value)
}

function handleUsePrompt(prompt: string) {
  promptDraft.value = prompt
}

function handleSend() {
  const text = promptDraft.value.trim()
  if (!text || props.streaming)
    return
  emit('send', { text, model: props.model })
  promptDraft.value = ''
}

function handleKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    handleSend()
  }
}
</script>

<template>
  <TxPageShell padded>
    <template #header>
      <TxPageHeader :title="title" :description="description" spacing="compact">
        <template #actions>
          <div class="flex flex-wrap items-center gap-2">
            <div class="w-44">
              <TxSelect
                :model-value="model"
                :options="modelOptions"
                aria-label="Model"
                @update:model-value="handleModelChange"
              />
            </div>
            <TxButton variant="primary" size="sm" @click="emit('newThread')">
              New thread
            </TxButton>
          </div>
        </template>
      </TxPageHeader>
    </template>

    <template #nav>
      <TxSection title="Threads" surface="solid" padded>
        <div v-if="threads.length > 0" class="flex flex-col gap-1">
          <button
            v-for="thread in threads"
            :key="thread.id"
            type="button"
            class="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-opacity hover:opacity-90"
            :class="thread.id === activeThreadId
              ? 'bg-tx-tint text-tx-primary font-medium ring-tx-line'
              : 'bg-transparent text-tx-regular'"
            @click="handleSelectThread(thread.id)"
          >
            <span class="min-w-0 truncate">{{ thread.title }}</span>
            <span v-if="thread.updatedAt" class="shrink-0 text-xs text-tx-muted">
              {{ thread.updatedAt }}
            </span>
          </button>
        </div>

        <TxEmptyState
          v-else
          preset="empty"
          title="No threads yet"
          description="Start a conversation to keep history organized."
          size="sm"
        />
      </TxSection>
    </template>

    <template #aside>
      <TxSection title="Context & tools" surface="solid" padded>
        <slot name="aside">
          <p class="text-xs leading-relaxed text-tx-subtle">
            {{ contextSummary }}
          </p>
        </slot>
      </TxSection>
    </template>

    <div class="flex min-w-0 flex-col gap-4">
      <TxSection title="Conversation" surface="solid" padded>
        <template #actions>
          <TxTag
            :label="streaming ? 'Streaming' : 'Ready'"
            size="sm"
            variant="soft"
          />
        </template>

        <!-- Consumers with @talex-touch/tuffex-ai can pass <TxChatList> via #messages -->
        <slot name="messages" :messages="messages" :streaming="streaming">
          <div
            v-if="messages.length > 0"
            class="flex flex-col gap-3"
            role="log"
            aria-live="polite"
          >
            <div
              v-for="message in messages"
              :key="message.id"
              class="min-w-0 rounded-xl px-4 py-3 ring-tx-line"
              :class="message.role === 'user' ? 'bg-tx-tint' : 'bg-tx-base'"
            >
              <div class="mb-1 flex items-center justify-between gap-2">
                <span class="text-xs font-medium text-tx-primary">
                  {{ message.role === 'user' ? 'You' : 'Assistant' }}
                </span>
                <span v-if="message.timestamp" class="text-xs text-tx-muted">
                  {{ message.timestamp }}
                </span>
              </div>
              <p class="whitespace-pre-wrap text-sm leading-relaxed text-tx-regular">
                {{ message.content }}
              </p>
            </div>
          </div>

          <div v-else class="flex flex-col gap-4">
            <TxEmptyState
              preset="guide"
              title="Start a new session"
              description="Pick a starter prompt below or write your own instruction."
              size="sm"
            />
            <TxGrid variant="3up" gap="sm">
              <TxCard
                v-for="starter in starterPrompts"
                :key="starter"
                shadow="none"
                size="sm"
              >
                <div class="flex h-full flex-col justify-between gap-3">
                  <p class="text-xs leading-relaxed text-tx-regular">
                    {{ starter }}
                  </p>
                  <div>
                    <TxButton variant="ghost" size="sm" @click="handleUsePrompt(starter)">
                      Use prompt
                    </TxButton>
                  </div>
                </div>
              </TxCard>
            </TxGrid>
          </div>
        </slot>
      </TxSection>

      <!-- Consumers with @talex-touch/tuffex-ai can pass <TxChatComposer> via #composer -->
      <slot name="composer" :streaming="streaming" :send="handleSend">
        <TxSection surface="solid" padded>
          <form class="flex flex-col gap-3" @submit.prevent="handleSend">
            <TxField
              label="Prompt"
              for-id="ai-workspace-prompt"
              hint="Press Cmd/Ctrl + Enter to send."
            >
              <TxInput
                id="ai-workspace-prompt"
                v-model="promptDraft"
                type="textarea"
                :rows="3"
                placeholder="Ask a question or describe a task..."
                @keydown="handleKeydown"
              />
            </TxField>

            <div class="flex items-center justify-end gap-2">
              <TxButton
                v-if="streaming"
                variant="danger"
                size="sm"
                @click="emit('stop')"
              >
                Stop
              </TxButton>
              <TxButton
                variant="primary"
                size="sm"
                native-type="submit"
                :disabled="!canSend"
              >
                Send
              </TxButton>
            </div>
          </form>
        </TxSection>
      </slot>
    </div>
  </TxPageShell>
</template>
