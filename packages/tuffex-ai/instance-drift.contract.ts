import type { TxConversationStream, TxConversationStreamInstance } from './src/conversation-stream/index'

type ExposedOf<T> = T extends (...args: any[]) => infer R
  ? R extends { __ctx?: infer Ctx }
    ? NonNullable<Ctx> extends { expose: (exposed: infer E) => void }
      ? E
      : never
    : never
  : never

type Assert<T extends true> = T
type Extends<A, B> = [A] extends [B] ? true : false
type IsAny<T> = 0 extends 1 & T ? true : false
type Not<T extends boolean> = T extends true ? false : true

type ConversationStreamExposed = ExposedOf<typeof TxConversationStream>

type _ConversationStreamExposeIsNotAny = Assert<Not<IsAny<ConversationStreamExposed>>>
type _ConversationStreamKeysComplete = Assert<Extends<keyof TxConversationStreamInstance, keyof ConversationStreamExposed>>
type _ConversationStreamKeysExact = Assert<Extends<keyof ConversationStreamExposed, keyof TxConversationStreamInstance>>
type _ConversationStreamNoStaleMethodInInterface = Assert<Extends<ConversationStreamExposed, TxConversationStreamInstance>>
type _ConversationStreamNoUndocumentedExpose = Assert<Extends<TxConversationStreamInstance, ConversationStreamExposed>>

// @ts-expect-error — a bogus shape is deliberately not assignable to the interface
type _ConversationStreamNegativeControl = Assert<Extends<{ __drift_probe__: () => void }, TxConversationStreamInstance>>

export type ConversationStreamInstanceDriftContract = [
  _ConversationStreamExposeIsNotAny,
  _ConversationStreamKeysComplete,
  _ConversationStreamKeysExact,
  _ConversationStreamNoStaleMethodInInterface,
  _ConversationStreamNoUndocumentedExpose,
]
