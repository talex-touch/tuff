declare module 'virtual:tuffex-wc-runtime' {
  export interface TuffexWcModule {
    registerTuffexElements?: (options?: Record<string, unknown>) => void
    WC_ELEMENTS_MANIFEST?: Record<string, unknown>
    [key: string]: unknown
  }

  export const available: boolean
  export const reason: string
  export function loadTuffexWcRuntime(): Promise<TuffexWcModule | null>
}

declare module 'virtual:tuffex-react-runtime' {
  export interface ReactRootLike {
    render: (element: unknown) => void
    unmount: () => void
  }

  export interface ReactModuleLike {
    createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown
    Fragment: unknown
    useState: <T>(initial: T | (() => T)) => [T, (next: T | ((prev: T) => T)) => void]
  }

  export interface TuffexReactRuntime {
    React: ReactModuleLike
    createRoot: (container: Element) => ReactRootLike
    TuffexReact: Record<string, unknown>
  }

  export const available: boolean
  export const reason: string
  export function loadTuffexReactRuntime(): Promise<TuffexReactRuntime | null>
}

declare module 'react' {
  namespace React {
    interface ReactElement {
      type: unknown
      props: unknown
      key: string | null
    }
  }

  const React: {
    createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => React.ReactElement
    Fragment: unknown
    useState: <T>(initial: T | (() => T)) => [T, (next: T | ((prev: T) => T)) => void]
  }

  export default React
}

declare module 'react-dom/server' {
  export function renderToStaticMarkup(element: unknown): string
}
