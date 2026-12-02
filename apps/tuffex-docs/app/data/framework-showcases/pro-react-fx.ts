import type { ReactShowcasePart } from './types'
import { pickReactComponent } from './types'

export type ProReactFxShowcaseId
  = | 'base-anchor'
    | 'base-surface'
    | 'border-beam'
    | 'crystalized-ball'
    | 'distortion-wave'
    | 'fusion-surface'
    | 'glass-surface'
    | 'gradient-ascii'
    | 'gradual-blur'
    | 'icon-morph'
    | 'image-generation'
    | 'liquid'
    | 'metal-fx'
    | 'micro-slats'
    | 'neon-text'
    | 'pixel-field'
    | 'prism-glow'
    | 'touch-surface'

export const PRO_REACT_FX_SHOWCASES: Readonly<Record<ProReactFxShowcaseId, ReactShowcasePart>> = {
  'base-anchor': {
    reactCode: locale => `import { TxBaseAnchor, TxButton } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function BaseAnchorDemo() {
  return (
    <TxBaseAnchor
      placement="bottom-start"
      showArrow
      reference={<TxButton variant="primary">${locale === 'zh' ? '打开浮层' : 'Open panel'}</TxButton>}
    >
      <div style={{ width: 220, padding: 12 }}>
        ${locale === 'zh' ? '锚点定位折射浮层内容。' : 'Anchored refraction panel content.'}
      </div>
    </TxBaseAnchor>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxBaseAnchor = pickReactComponent(TuffexReact, 'TxBaseAnchor')
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      return React.createElement(
        TxBaseAnchor,
        {
          placement: 'bottom-start',
          showArrow: true,
          reference: React.createElement(TxButton, { variant: 'primary' }, locale === 'zh' ? '打开浮层' : 'Open panel'),
        },
        React.createElement(
          'div',
          { style: { width: 220, padding: 12 } },
          locale === 'zh' ? '锚点定位折射浮层内容。' : 'Anchored refraction panel content.',
        ),
      )
    },
  },

  'base-surface': {
    reactCode: locale => `import { TxBaseSurface } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function BaseSurfaceDemo() {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
      <TxBaseSurface mode="pure" flowLight="rim" radius={14}>
        <div style={{ padding: 14 }}>${locale === 'zh' ? '纯净表面' : 'pure'}</div>
      </TxBaseSurface>
      <TxBaseSurface mode="blur" flowLight="rim" radius={14}>
        <div style={{ padding: 14 }}>${locale === 'zh' ? '毛玻璃' : 'blur'}</div>
      </TxBaseSurface>
      <TxBaseSurface mode="refraction" flowLight="rim" radius={14}>
        <div style={{ padding: 14 }}>${locale === 'zh' ? '折射琉光' : 'refraction'}</div>
      </TxBaseSurface>
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxBaseSurface = pickReactComponent(TuffexReact, 'TxBaseSurface')
      const modes = [
        { mode: 'pure', label: locale === 'zh' ? '纯净表面' : 'pure' },
        { mode: 'blur', label: locale === 'zh' ? '毛玻璃' : 'blur' },
        { mode: 'refraction', label: locale === 'zh' ? '折射琉光' : 'refraction' },
      ]
      return React.createElement(
        'div',
        { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 } },
        ...modes.map(item =>
          React.createElement(
            TxBaseSurface,
            { key: item.mode, mode: item.mode, flowLight: 'rim', radius: 14 },
            React.createElement('div', { style: { padding: 14 } }, item.label),
          ),
        ),
      )
    },
  },

  'border-beam': {
    reactCode: locale => `import { TxBorderBeam, TxCard } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function BorderBeamDemo() {
  return (
    <TxBorderBeam theme="auto" borderRadius={16}>
      <TxCard radius={16} padding={20} shadow="none">
        <strong>${locale === 'zh' ? '正在同步工作区' : 'Syncing workspace'}</strong>
        <div style={{ fontSize: 12, opacity: 0.72 }}>
          ${locale === 'zh' ? '上传 24 个变更文件' : 'Uploading 24 changed files'}
        </div>
      </TxCard>
    </TxBorderBeam>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxBorderBeam = pickReactComponent(TuffexReact, 'TxBorderBeam')
      const TxCard = pickReactComponent(TuffexReact, 'TxCard')
      return React.createElement(
        TxBorderBeam,
        { theme: 'auto', borderRadius: 16 },
        React.createElement(
          TxCard,
          { radius: 16, padding: 20, shadow: 'none' },
          React.createElement('strong', null, locale === 'zh' ? '正在同步工作区' : 'Syncing workspace'),
          React.createElement(
            'div',
            { style: { fontSize: 12, opacity: 0.72 } },
            locale === 'zh' ? '上传 24 个变更文件' : 'Uploading 24 changed files',
          ),
        ),
      )
    },
  },

  'crystalized-ball': {
    reactCode: () => `import { TxCrystalizedBall } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function CrystalizedBallDemo() {
  return <TxCrystalizedBall preset="plasma" motion="rise" style={{ height: 240 }} />
}`,
    renderReact: (React, TuffexReact) => {
      const TxCrystalizedBall = pickReactComponent(TuffexReact, 'TxCrystalizedBall')
      return React.createElement(TxCrystalizedBall, {
        preset: 'plasma',
        motion: 'rise',
        style: { height: 240, width: '100%' },
      })
    },
  },

  'distortion-wave': {
    reactCode: locale => `import { TxDistortionWave } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function DistortionWaveDemo() {
  return (
    <TxDistortionWave
      type="vertical"
      palette="colorful"
      cornerRadius={20}
      revealedContent={<div style={{ padding: 20 }}>${locale === 'zh' ? '已完成切换' : 'After wave'}</div>}
    >
      <div style={{ padding: 20 }}>${locale === 'zh' ? '切换前内容' : 'Before wave'}</div>
    </TxDistortionWave>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxDistortionWave = pickReactComponent(TuffexReact, 'TxDistortionWave')
      return React.createElement(
        TxDistortionWave,
        {
          type: 'vertical',
          palette: 'colorful',
          cornerRadius: 20,
          revealedContent: React.createElement('div', { style: { padding: 20 } }, locale === 'zh' ? '已完成切换' : 'After wave'),
        },
        React.createElement('div', { style: { padding: 20 } }, locale === 'zh' ? '切换前内容' : 'Before wave'),
      )
    },
  },

  'fusion-surface': {
    reactCode: locale => `import { TxFusionSurface } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function FusionSurfaceDemo() {
  return (
    <TxFusionSurface
      radius={18}
      fillet={12}
      buds={[{ id: 'top', edge: 'top', width: 64, height: 24 }]}
    >
      <div style={{ padding: 20 }}>${locale === 'zh' ? '可生长边缘凸起的融合底板' : 'Fusion surface with edge buds'}</div>
    </TxFusionSurface>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxFusionSurface = pickReactComponent(TuffexReact, 'TxFusionSurface')
      return React.createElement(
        TxFusionSurface,
        {
          radius: 18,
          fillet: 12,
          buds: [{ id: 'top', edge: 'top', width: 64, height: 24 }],
        },
        React.createElement('div', { style: { padding: 20 } }, locale === 'zh' ? '可生长边缘凸起的融合底板' : 'Fusion surface with edge buds'),
      )
    },
  },

  'glass-surface': {
    reactCode: locale => `import { TxGlassSurface } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function GlassSurfaceDemo() {
  return (
    <TxGlassSurface width={320} height={140} borderRadius={20} backgroundOpacity={0.08}>
      <div style={{ padding: 16 }}>
        <strong>${locale === 'zh' ? '玻璃手记' : 'Glass Journal'}</strong>
        <p>${locale === 'zh' ? '层次清晰，景深可见' : 'Layered clarity with visible depth'}</p>
      </div>
    </TxGlassSurface>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxGlassSurface = pickReactComponent(TuffexReact, 'TxGlassSurface')
      return React.createElement(
        TxGlassSurface,
        { width: 320, height: 140, borderRadius: 20, backgroundOpacity: 0.08 },
        React.createElement(
          'div',
          { style: { padding: 16 } },
          React.createElement('strong', null, locale === 'zh' ? '玻璃手记' : 'Glass Journal'),
          React.createElement('p', { style: { margin: '6px 0 0' } }, locale === 'zh' ? '层次清晰，景深可见' : 'Layered clarity with visible depth'),
        ),
      )
    },
  },

  'gradient-ascii': {
    reactCode: locale => `import { TxGradientAscii } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function GradientAsciiDemo() {
  return (
    <TxGradientAscii preset="atmosphere" shape="horizon" style={{ height: 220, borderRadius: 14 }}>
      <div style={{ padding: 16, color: '#fff', fontWeight: 600 }}>
        ${locale === 'zh' ? '悬停扰动字符 · 点击释放波纹' : 'Hover to scramble · Click for ripples'}
      </div>
    </TxGradientAscii>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxGradientAscii = pickReactComponent(TuffexReact, 'TxGradientAscii')
      return React.createElement(
        TxGradientAscii,
        { preset: 'atmosphere', shape: 'horizon', style: { height: 220, width: '100%', borderRadius: 14 } },
        React.createElement(
          'div',
          { style: { padding: 16, color: '#fff', fontWeight: 600 } },
          locale === 'zh' ? '悬停扰动字符 · 点击释放波纹' : 'Hover to scramble · Click for ripples',
        ),
      )
    },
  },

  'gradual-blur': {
    reactCode: locale => `import { TxGradualBlur } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function GradualBlurDemo() {
  return (
    <div style={{ position: 'relative', height: 200, overflow: 'hidden', borderRadius: 12, border: '1px solid var(--tx-border-color)' }}>
      <div style={{ height: '100%', overflowY: 'auto', padding: 16 }}>
        <strong>${locale === 'zh' ? '渐进模糊滚动区' : 'Scrollable Content'}</strong>
        <p>${locale === 'zh' ? '模糊向底部边缘逐层加深，文本平滑淡出。' : 'The blur builds toward the bottom edge so content fades out softly.'}</p>
      </div>
      <TxGradualBlur target="parent" position="bottom" height="5rem" strength={2} divCount={5} curve="bezier" />
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxGradualBlur = pickReactComponent(TuffexReact, 'TxGradualBlur')
      return React.createElement(
        'div',
        { style: { position: 'relative', height: 200, overflow: 'hidden', borderRadius: 12, border: '1px solid var(--tx-border-color)' } },
        React.createElement(
          'div',
          { style: { height: '100%', overflowY: 'auto', padding: 16 } },
          React.createElement('strong', null, locale === 'zh' ? '渐进模糊滚动区' : 'Scrollable Content'),
          React.createElement('p', null, locale === 'zh' ? '模糊向底部边缘逐层加深，文本平滑淡出。' : 'The blur builds toward the bottom edge so content fades out softly.'),
        ),
        React.createElement(TxGradualBlur, {
          target: 'parent',
          position: 'bottom',
          height: '5rem',
          strength: 2,
          divCount: 5,
          curve: 'bezier',
        }),
      )
    },
  },

  'icon-morph': {
    reactCode: locale => `import { useState } from 'react'
import { TxButton, TxIconMorph } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function IconMorphDemo() {
  const [icon, setIcon] = useState<'menu' | 'close'>('menu')
  return (
    <div className="tuff-demo-row">
      <TxIconMorph icon={icon} size={36} spring="snappy" label="${locale === 'zh' ? '切换图标' : 'Toggle icon'}" />
      <TxButton onClick={() => setIcon(v => (v === 'menu' ? 'close' : 'menu'))}>
        ${locale === 'zh' ? '变形切换' : 'Morph'}
      </TxButton>
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxIconMorph = pickReactComponent(TuffexReact, 'TxIconMorph')
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      function Demo() {
        const [icon, setIcon] = React.useState<'menu' | 'close'>('menu')
        return React.createElement(
          'div',
          { className: 'tuff-fw-stage__row' },
          React.createElement(TxIconMorph, { icon, size: 36, spring: 'snappy', label: locale === 'zh' ? '切换图标' : 'Toggle icon' }),
          React.createElement(TxButton, { onClick: () => setIcon(v => (v === 'menu' ? 'close' : 'menu')) }, locale === 'zh' ? '变形切换' : 'Morph'),
        )
      }
      return React.createElement(Demo)
    },
  },

  'image-generation': {
    reactCode: locale => `import { TxImageGeneration } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ImageGenerationDemo() {
  return (
    <TxImageGeneration preset="pixels-organic">
      <div role="img" aria-label="${locale === 'zh' ? '正在生成图像' : 'Generating image'}" style={{ width: 220, height: 180, borderRadius: 16 }} />
    </TxImageGeneration>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxImageGeneration = pickReactComponent(TuffexReact, 'TxImageGeneration')
      return React.createElement(
        TxImageGeneration,
        { preset: 'pixels-organic' },
        React.createElement('div', {
          role: 'img',
          'aria-label': locale === 'zh' ? '正在生成图像' : 'Generating image',
          style: { width: 220, height: 180, borderRadius: 16 },
        }),
      )
    },
  },

  liquid: {
    reactCode: locale => `import { TxLiquid, TxLiquidItem } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function LiquidDemo() {
  return (
    <TxLiquid blur={6} contrast={18}>
      <TxLiquidItem x={0} y={0}>
        <button type="button">${locale === 'zh' ? '星标' : 'Star'}</button>
      </TxLiquidItem>
      <TxLiquidItem x={56} y={0}>
        <button type="button">${locale === 'zh' ? '添加' : 'Add'}</button>
      </TxLiquidItem>
    </TxLiquid>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxLiquid = pickReactComponent(TuffexReact, 'TxLiquid')
      const TxLiquidItem = pickReactComponent(TuffexReact, 'TxLiquidItem')
      return React.createElement(
        TxLiquid,
        { blur: 6, contrast: 18 },
        React.createElement(TxLiquidItem, { x: 0, y: 0 }, React.createElement('button', { type: 'button' }, locale === 'zh' ? '星标' : 'Star')),
        React.createElement(TxLiquidItem, { x: 56, y: 0 }, React.createElement('button', { type: 'button' }, locale === 'zh' ? '添加' : 'Add')),
      )
    },
  },

  'metal-fx': {
    reactCode: locale => `import { TxMetalBadge, TxMetalFx, TxMetalText } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MetalFxDemo() {
  return (
    <div className="tuff-demo-row">
      <TxMetalFx preset="chromatic">
        <button type="button">${locale === 'zh' ? '升级 Pro' : 'Upgrade Pro'}</button>
      </TxMetalFx>
      <TxMetalBadge preset="silver">${locale === 'zh' ? '金属徽章' : 'PRO'}</TxMetalBadge>
      <TxMetalText preset="gold">${locale === 'zh' ? '质感标题' : 'Metallic'}</TxMetalText>
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMetalFx = pickReactComponent(TuffexReact, 'TxMetalFx')
      const TxMetalBadge = pickReactComponent(TuffexReact, 'TxMetalBadge')
      const TxMetalText = pickReactComponent(TuffexReact, 'TxMetalText')
      return React.createElement(
        'div',
        { className: 'tuff-fw-stage__row' },
        React.createElement(TxMetalFx, { preset: 'chromatic' }, React.createElement('button', { type: 'button' }, locale === 'zh' ? '升级 Pro' : 'Upgrade Pro')),
        React.createElement(TxMetalBadge, { preset: 'silver' }, locale === 'zh' ? '金属徽章' : 'PRO'),
        React.createElement(TxMetalText, { preset: 'gold' }, locale === 'zh' ? '质感标题' : 'Metallic'),
      )
    },
  },

  'micro-slats': {
    reactCode: () => `import { TxMicroSlats } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MicroSlatsDemo() {
  return <TxMicroSlats preset="swell" color="#a855f7" style={{ height: 220, borderRadius: 14 }} />
}`,
    renderReact: (React, TuffexReact) => {
      const TxMicroSlats = pickReactComponent(TuffexReact, 'TxMicroSlats')
      return React.createElement(TxMicroSlats, {
        preset: 'swell',
        color: '#a855f7',
        style: { height: 220, width: '100%', borderRadius: 14 },
      })
    },
  },

  'neon-text': {
    reactCode: locale => `import { TxNeonText } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function NeonTextDemo() {
  return <TxNeonText text="${locale === 'zh' ? '霓虹夜色' : 'Open Late'}" color="#ff3d8b" theme="dark" />
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxNeonText = pickReactComponent(TuffexReact, 'TxNeonText')
      return React.createElement(TxNeonText, {
        text: locale === 'zh' ? '霓虹夜色' : 'Open Late',
        color: '#ff3d8b',
        theme: 'dark',
      })
    },
  },

  'pixel-field': {
    reactCode: () => `import { TxPixelField } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function PixelFieldDemo() {
  return <TxPixelField preset="leaf" palette="emerald" stage="obsidian" />
}`,
    renderReact: (React, TuffexReact) => {
      const TxPixelField = pickReactComponent(TuffexReact, 'TxPixelField')
      return React.createElement(TxPixelField, {
        preset: 'leaf',
        palette: 'emerald',
        stage: 'obsidian',
      })
    },
  },

  'prism-glow': {
    reactCode: locale => `import { TxPrismGlow } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function PrismGlowDemo() {
  return (
    <TxPrismGlow palette="spectrum" placement="bottom">
      <div style={{ padding: 18 }}>${locale === 'zh' ? '棱镜光晕容器' : 'Generating canvas'}</div>
    </TxPrismGlow>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxPrismGlow = pickReactComponent(TuffexReact, 'TxPrismGlow')
      return React.createElement(
        TxPrismGlow,
        { palette: 'spectrum', placement: 'bottom' },
        React.createElement('div', { style: { padding: 18 } }, locale === 'zh' ? '棱镜光晕容器' : 'Generating canvas'),
      )
    },
  },

  'touch-surface': {
    reactCode: locale => `import { TxTouchSurface } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function TouchSurfaceDemo() {
  return (
    <TxTouchSurface surface="base" mode="refraction" radius={16}>
      <div style={{ padding: 16 }}>${locale === 'zh' ? '液态按压反馈表面' : 'Liquid touch surface'}</div>
    </TxTouchSurface>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxTouchSurface = pickReactComponent(TuffexReact, 'TxTouchSurface')
      return React.createElement(
        TxTouchSurface,
        { surface: 'base', mode: 'refraction', radius: 16 },
        React.createElement('div', { style: { padding: 16 } }, locale === 'zh' ? '液态按压反馈表面' : 'Liquid touch surface'),
      )
    },
  },
}
