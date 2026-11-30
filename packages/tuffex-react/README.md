# @talex-touch/tuffex-react

First-class React 18 / 19 component library for TuffEx sharing `--tx-*` design tokens and `.tx-*` styles.

## Installation

```bash
npm install @talex-touch/tuffex-react
```

Import the stylesheet once at your app root:

```tsx
import '@talex-touch/tuffex-react/style.css'
```

## Usage (React & Next.js App Router)

The main entry ships with a `"use client"` boundary so components can be imported in Next.js App Router as well as Vite/SPA setups.

```tsx
import { TxButton, TxCard, TxInput } from '@talex-touch/tuffex-react'

export function Example() {
  return (
    <TxCard header="Quick Settings">
      <TxInput placeholder="Search..." />
      <TxButton variant="primary">Save</TxButton>
    </TxCard>
  )
}
```

## Component Manifest

```ts
import { REACT_COMPONENT_IDS, REACT_COMPONENTS_MANIFEST } from '@talex-touch/tuffex-react/manifest'

export const manifestSummary = {
  count: REACT_COMPONENT_IDS.length,
  items: REACT_COMPONENTS_MANIFEST,
}
```

## License

MPL-2.0
