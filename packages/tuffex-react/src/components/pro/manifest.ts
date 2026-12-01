import type { ReactComponentManifestEntry } from '../../manifest'

/**
 * Locked 17-module manifest of the Pro Suite modules with a native React port.
 * Matches `tuffex-core/compat`.
 */
export const PRO_REACT_MANIFEST: Readonly<Record<string, ReactComponentManifestEntry>> = {
  // Tier A (9)
  'corner-overlay': {
    id: 'corner-overlay',
    exports: ['TxCornerOverlay'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxCornerOverlay placement="top-right" overlay={<span>3</span>}><button type="button">Inbox</button></TxCornerOverlay>`,
  },
  'edge-fade-mask': {
    id: 'edge-fade-mask',
    exports: ['TxEdgeFadeMask'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxEdgeFadeMask axis="vertical" size={24} style={{ maxHeight: 160, overflow: 'auto' }}><p>Long content fades out at the scroll edges.</p></TxEdgeFadeMask>`,
  },
  'flow-light': {
    id: 'flow-light',
    exports: ['TxFlowLight'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<div style={{ position: 'relative', padding: 24 }}><TxFlowLight variant="rim" intensity={0.8} />Flowing rim light</div>`,
  },
  'glow-text': {
    id: 'glow-text',
    exports: ['TxGlowText'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxGlowText durationMs={1800}>Glowing headline</TxGlowText>`,
  },
  'gradient-border': {
    id: 'gradient-border',
    exports: ['TxGradientBorder'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxGradientBorder borderWidth={2} borderRadius={12} padding={16}>Gradient border card</TxGradientBorder>`,
  },
  'keyframe-stroke-text': {
    id: 'keyframe-stroke-text',
    exports: ['TxKeyframeStrokeText'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxKeyframeStrokeText text="TuffEx" durationMs={2400} />`,
  },
  'outline-border': {
    id: 'outline-border',
    exports: ['TxOutlineBorder'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxOutlineBorder variant="ring-offset" borderRadius={12} padding={12}>Outlined content</TxOutlineBorder>`,
  },
  'signal-meter': {
    id: 'signal-meter',
    exports: ['TxSignalMeter'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxSignalMeter value={3} max={4} label="Signal" />`,
  },
  'tuff-logo-stroke': {
    id: 'tuff-logo-stroke',
    exports: ['TxTuffLogoStroke'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxTuffLogoStroke size={64} mode="breathe" />`,
  },

  // Tier C (2)
  'fusion': {
    id: 'fusion',
    exports: ['TxFusion'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxFusion trigger="hover" a={<span>Tuff</span>} b={<span>Ex</span>} />`,
  },
  'text-transformer': {
    id: 'text-transformer',
    exports: ['TxTextTransformer'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxTextTransformer text="Hello, TuffEx" mode="fade" durationMs={320} />`,
  },

  // Tier D (6)
  'auto-sizer': {
    id: 'auto-sizer',
    exports: ['TxAutoSizer'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxAutoSizer width height durationMs={200}><div>Content that grows and shrinks</div></TxAutoSizer>`,
  },
  'floating': {
    id: 'floating',
    exports: ['TxFloating', 'TxFloatingElement'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxFloating sensitivity={0.6}><TxFloatingElement depth={1}>Card</TxFloatingElement><TxFloatingElement depth={2}>Badge</TxFloatingElement></TxFloating>`,
  },
  'morph': {
    id: 'morph',
    exports: ['TxMorph'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxMorph morphKey="compact" spring="smooth" radius={12}><span>Compact</span></TxMorph>`,
  },
  'resize-box': {
    id: 'resize-box',
    exports: ['TxResizeBox'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxResizeBox width={320} height={160} duration={360}>Resizable panel</TxResizeBox>`,
  },
  'stagger': {
    id: 'stagger',
    exports: ['TxStagger'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxStagger appear delayStep={60}><div key="a">Alpha</div><div key="b">Beta</div><div key="c">Gamma</div></TxStagger>`,
  },
  'virtual-list': {
    id: 'virtual-list',
    exports: ['TxVirtualList'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxVirtualList items={Array.from({ length: 1000 }, (_, i) => 'Row ' + (i + 1))} itemHeight={32} height={240} renderItem={({ item }) => <div>{item}</div>} />`,
  },
}
