import type { ReactComponentManifestEntry } from '../../manifest'

/**
 * Locked 15-module manifest of the Pro Suite Surfaces / Visual FX / Typography
 * native React ports. Tiers match `tuffex-core/compat`.
 */
export const PRO_FX_REACT_MANIFEST: Readonly<Record<string, ReactComponentManifestEntry>> = {
  // Tier A (5)
  'base-surface': {
    id: 'base-surface',
    exports: ['TxBaseSurface'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxBaseSurface mode="refraction" flowLight="rim" radius={14}><div style={{ padding: 14 }}>Refraction surface</div></TxBaseSurface>`,
  },
  'border-beam': {
    id: 'border-beam',
    exports: ['TxBorderBeam'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxBorderBeam theme="auto" borderRadius={16}><div style={{ padding: 16 }}>Syncing workspace</div></TxBorderBeam>`,
  },
  'gradual-blur': {
    id: 'gradual-blur',
    exports: ['TxGradualBlur'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<div style={{ position: 'relative', height: 220, overflow: 'hidden' }}><TxGradualBlur target="parent" position="bottom" height="6rem" strength={2} divCount={5} curve="bezier" /></div>`,
  },
  'neon-text': {
    id: 'neon-text',
    exports: ['TxNeonText'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxNeonText text="Open Late" color="#ff3d8b" theme="dark" />`,
  },
  'prism-glow': {
    id: 'prism-glow',
    exports: ['TxPrismGlow'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxPrismGlow palette="spectrum" placement="bottom"><div style={{ padding: 18 }}>Generating canvas</div></TxPrismGlow>`,
  },

  // Tier C (11)
  'crystalized-ball': {
    id: 'crystalized-ball',
    exports: ['TxCrystalizedBall'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxCrystalizedBall preset="plasma" style={{ height: 260 }} />`,
  },
  'fusion-surface': {
    id: 'fusion-surface',
    exports: ['TxFusionSurface'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxFusionSurface radius={18} fillet={12} buds={[{ id: 'top', edge: 'top', width: 64, height: 24 }]}><div style={{ padding: 20 }}>Fusion surface</div></TxFusionSurface>`,
  },
  'glass-surface': {
    id: 'glass-surface',
    exports: ['TxGlassSurface'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxGlassSurface width={320} height={140} borderRadius={20} backgroundOpacity={0.08}><div>Glass surface</div></TxGlassSurface>`,
  },
  'gradient-ascii': {
    id: 'gradient-ascii',
    exports: ['TxGradientAscii'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxGradientAscii preset="atmosphere" shape="horizon" style={{ height: 220 }} />`,
  },
  'icon-morph': {
    id: 'icon-morph',
    exports: ['TxIconMorph'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxIconMorph icon="menu" size={32} spring="snappy" label="Menu" />`,
  },
  'image-generation': {
    id: 'image-generation',
    exports: ['TxImageGeneration'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxImageGeneration preset="pixels-organic"><div style={{ width: 220, height: 220, borderRadius: 18 }} /></TxImageGeneration>`,
  },
  'liquid': {
    id: 'liquid',
    exports: ['TxLiquid', 'TxLiquidItem'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxLiquid blur={6} contrast={18}><TxLiquidItem x={0} y={0}><button type="button">A</button></TxLiquidItem><TxLiquidItem x={48} y={0}><button type="button">B</button></TxLiquidItem></TxLiquid>`,
  },
  'metal-fx': {
    id: 'metal-fx',
    exports: ['TxMetalFx', 'TxMetalBadge', 'TxMetalText'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxMetalFx preset="chromatic"><button type="button">Upgrade</button></TxMetalFx>`,
  },
  'micro-slats': {
    id: 'micro-slats',
    exports: ['TxMicroSlats'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxMicroSlats preset="swell" style={{ height: 220 }} />`,
  },
  'pixel-field': {
    id: 'pixel-field',
    exports: ['TxPixelField'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxPixelField preset="leaf" palette="emerald" stage="obsidian" />`,
  },
  'touch-surface': {
    id: 'touch-surface',
    exports: ['TxTouchSurface'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxTouchSurface surface="base" mode="refraction" radius={16}><div style={{ padding: 16 }}>Liquid touch surface</div></TxTouchSurface>`,
  },

  // Tier D (2)
  'base-anchor': {
    id: 'base-anchor',
    exports: ['TxBaseAnchor'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxBaseAnchor placement="bottom-start" reference={<button type="button">Open panel</button>}><div>Anchored refraction panel</div></TxBaseAnchor>`,
  },
  'distortion-wave': {
    id: 'distortion-wave',
    exports: ['TxDistortionWave'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxDistortionWave type="vertical" revealedContent={<div>After wave</div>}><div>Before wave</div></TxDistortionWave>`,
  },
}
