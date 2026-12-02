import type { ReactShowcasePart } from './types'
import { pickReactComponent } from './types'

export type ProReactMotionSuiteShowcaseId
  = | 'card-spread'
    | 'carousel-3d'
    | 'data-mosaic'
    | 'deployment-deck'
    | 'device-mockup'
    | 'flip-book'
    | 'flip-overlay'
    | 'fold-page'
    | 'motion'
    | 'motion-button'
    | 'motion-control'
    | 'motion-dock'
    | 'motion-form'
    | 'motion-loader'
    | 'motion-metric'
    | 'motion-text'
    | 'motion-transition'
    | 'paper-crumple'
    | 'physics-motion'
    | 'transition'

export const PRO_REACT_MOTION_SUITE_SHOWCASES: Readonly<Record<ProReactMotionSuiteShowcaseId, ReactShowcasePart>> = {
  'card-spread': {
    reactCode: locale => `import { TxCardSpread } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function CardSpreadDemo() {
  return (
    <TxCardSpread
      variant="card-arc-5"
      items={[
        { id: '1', title: '${locale === 'zh' ? '卡片一' : 'Alpha'}' },
        { id: '2', title: '${locale === 'zh' ? '卡片二' : 'Beta'}' },
        { id: '3', title: '${locale === 'zh' ? '卡片三' : 'Gamma'}' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxCardSpread = pickReactComponent(TuffexReact, 'TxCardSpread')
      return React.createElement(TxCardSpread, {
        variant: 'card-arc-5',
        items: [
          { id: '1', title: locale === 'zh' ? '卡片一' : 'Alpha' },
          { id: '2', title: locale === 'zh' ? '卡片二' : 'Beta' },
          { id: '3', title: locale === 'zh' ? '卡片三' : 'Gamma' },
        ],
      })
    },
  },

  'carousel-3d': {
    reactCode: locale => `import { TxCarousel3D } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function Carousel3DDemo() {
  return (
    <TxCarousel3D
      variant="card-carousel"
      items={[
        { id: 'a', title: '${locale === 'zh' ? '视图 A' : 'Slide A'}' },
        { id: 'b', title: '${locale === 'zh' ? '视图 B' : 'Slide B'}' },
        { id: 'c', title: '${locale === 'zh' ? '视图 C' : 'Slide C'}' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxCarousel3D = pickReactComponent(TuffexReact, 'TxCarousel3D')
      return React.createElement(TxCarousel3D, {
        variant: 'card-carousel',
        items: [
          { id: 'a', title: locale === 'zh' ? '视图 A' : 'Slide A' },
          { id: 'b', title: locale === 'zh' ? '视图 B' : 'Slide B' },
          { id: 'c', title: locale === 'zh' ? '视图 C' : 'Slide C' },
        ],
      })
    },
  },

  'data-mosaic': {
    reactCode: () => `import { TxDataMosaic } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function DataMosaicDemo() {
  return <TxDataMosaic source="fluid" palette="aurora" cell={22} aspectRatio="16 / 9" />
}`,
    renderReact: (React, TuffexReact) => {
      const TxDataMosaic = pickReactComponent(TuffexReact, 'TxDataMosaic')
      return React.createElement(TxDataMosaic, {
        source: 'fluid',
        palette: 'aurora',
        cell: 22,
        aspectRatio: '16 / 9',
        style: { width: 320 },
      })
    },
  },

  'deployment-deck': {
    reactCode: locale => `import { TxDeploymentDeck } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function DeploymentDeckDemo() {
  return (
    <TxDeploymentDeck
      stages={[
        { id: 'build', title: '${locale === 'zh' ? '构建产物' : 'Build bundle'}', status: 'success', duration: 4.2 },
        { id: 'edge', title: '${locale === 'zh' ? '边缘节点部署' : 'Deploying to edge'}', status: 'running', progress: 0.92, log: 'EDGE 92%' },
      ]}
      activeIndex={1}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxDeploymentDeck = pickReactComponent(TuffexReact, 'TxDeploymentDeck')
      return React.createElement(TxDeploymentDeck, {
        stages: [
          { id: 'build', title: locale === 'zh' ? '构建产物' : 'Build bundle', status: 'success', duration: 4.2 },
          { id: 'edge', title: locale === 'zh' ? '边缘节点部署' : 'Deploying to edge', status: 'running', progress: 0.92, log: 'EDGE 92%' },
        ],
        activeIndex: 1,
      })
    },
  },

  'device-mockup': {
    reactCode: locale => `import { TxDeviceMockup } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function DeviceMockupDemo() {
  return (
    <TxDeviceMockup device="iphone-17-pro" title="${locale === 'zh' ? '移动端预览' : 'Mobile Preview'}">
      <div style={{ padding: 20 }}>${locale === 'zh' ? '应用内容预览' : 'App content'}</div>
    </TxDeviceMockup>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxDeviceMockup = pickReactComponent(TuffexReact, 'TxDeviceMockup')
      return React.createElement(
        TxDeviceMockup,
        { device: 'iphone-17-pro', title: locale === 'zh' ? '移动端预览' : 'Mobile Preview', maxHeight: 340 },
        React.createElement('div', { style: { padding: 20 } }, locale === 'zh' ? '应用内容预览' : 'App content'),
      )
    },
  },

  'flip-book': {
    reactCode: locale => `import { TxFlipBook } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function FlipBookDemo() {
  return (
    <TxFlipBook
      pages={[
        { id: 'p1', title: '${locale === 'zh' ? '封面' : 'Cover'}', body: '${locale === 'zh' ? '序章内容' : 'Introduction'}' },
        { id: 'p2', title: '${locale === 'zh' ? '第一章' : 'Chapter 1'}', body: '${locale === 'zh' ? '翻页详情' : 'Details'}' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxFlipBook = pickReactComponent(TuffexReact, 'TxFlipBook')
      return React.createElement(TxFlipBook, {
        pages: [
          { id: 'p1', title: locale === 'zh' ? '封面' : 'Cover', body: locale === 'zh' ? '序章内容' : 'Introduction' },
          { id: 'p2', title: locale === 'zh' ? '第一章' : 'Chapter 1', body: locale === 'zh' ? '翻页详情' : 'Details' },
        ],
      })
    },
  },

  'flip-overlay': {
    reactCode: locale => `import { useState } from 'react'
import { TxButton, TxFlipOverlay } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function FlipOverlayDemo() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <TxButton variant="primary" onClick={() => setOpen(true)}>
        ${locale === 'zh' ? '打开翻转浮层' : 'Open Flip Overlay'}
      </TxButton>
      <TxFlipOverlay open={open} onOpenChange={setOpen} ariaLabel="${locale === 'zh' ? '详情浮层' : 'Detail dialog'}">
        <div style={{ padding: 20 }}>${locale === 'zh' ? '展开后的详情内容' : 'Expanded content'}</div>
      </TxFlipOverlay>
    </>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const TxFlipOverlay = pickReactComponent(TuffexReact, 'TxFlipOverlay')
      function Demo() {
        const [open, setOpen] = React.useState(false)
        return React.createElement(
          React.Fragment,
          null,
          React.createElement(TxButton, { variant: 'primary', onClick: () => setOpen(true) }, locale === 'zh' ? '打开翻转浮层' : 'Open Flip Overlay'),
          React.createElement(
            TxFlipOverlay,
            { open, onOpenChange: setOpen, ariaLabel: locale === 'zh' ? '详情浮层' : 'Detail dialog' },
            React.createElement('div', { style: { padding: 20 } }, locale === 'zh' ? '展开后的详情内容' : 'Expanded content'),
          ),
        )
      }
      return React.createElement(Demo)
    },
  },

  'fold-page': {
    reactCode: locale => `import { TxFoldCorner, TxFoldPage } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function FoldPageDemo() {
  return (
    <div className="tuff-demo-stack">
      <TxFoldPage
        panels={[
          { id: 'a', title: '${locale === 'zh' ? '面板 A' : 'Panel A'}', content: '${locale === 'zh' ? '正面内容' : 'Front'}' },
          { id: 'b', title: '${locale === 'zh' ? '面板 B' : 'Panel B'}', content: '${locale === 'zh' ? '内页内容' : 'Back'}' },
        ]}
      />
      <TxFoldCorner under={<div>${locale === 'zh' ? '底层内容' : 'Revealed layer'}</div>}>
        <div>${locale === 'zh' ? '拖动折角预览' : 'Drag corner to peel'}</div>
      </TxFoldCorner>
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxFoldPage = pickReactComponent(TuffexReact, 'TxFoldPage')
      const TxFoldCorner = pickReactComponent(TuffexReact, 'TxFoldCorner')
      return React.createElement(
        'div',
        { className: 'tuff-fw-stage__stack' },
        React.createElement(TxFoldPage, {
          panels: [
            { id: 'a', title: locale === 'zh' ? '面板 A' : 'Panel A', content: locale === 'zh' ? '正面内容' : 'Front' },
            { id: 'b', title: locale === 'zh' ? '面板 B' : 'Panel B', content: locale === 'zh' ? '内页内容' : 'Back' },
          ],
        }),
        React.createElement(
          TxFoldCorner,
          { under: React.createElement('div', null, locale === 'zh' ? '底层内容' : 'Revealed layer') },
          React.createElement('div', null, locale === 'zh' ? '拖动折角预览' : 'Drag corner to peel'),
        ),
      )
    },
  },

  motion: {
    reactCode: locale => `import { TxMotion } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionDemo() {
  return (
    <TxMotion variant="fade-in-up" trigger="in-view">
      <div style={{ padding: 14 }}>${locale === 'zh' ? '动效入场块' : 'Animated block'}</div>
    </TxMotion>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotion = pickReactComponent(TuffexReact, 'TxMotion')
      return React.createElement(
        TxMotion,
        { variant: 'fade-in-up', trigger: 'in-view' },
        React.createElement('div', { style: { padding: 14 } }, locale === 'zh' ? '动效入场块' : 'Animated block'),
      )
    },
  },

  'motion-button': {
    reactCode: locale => `import { TxMotionButton } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionButtonDemo() {
  return <TxMotionButton variant="magnetic" label="${locale === 'zh' ? '磁吸动效按钮' : 'Launch action'}" />
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotionButton = pickReactComponent(TuffexReact, 'TxMotionButton')
      return React.createElement(TxMotionButton, {
        variant: 'magnetic',
        label: locale === 'zh' ? '磁吸动效按钮' : 'Launch action',
      })
    },
  },

  'motion-control': {
    reactCode: locale => `import { TxMotionControl } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionControlDemo() {
  return (
    <TxMotionControl
      variant="tab-bar"
      items={[
        { value: 'overview', label: '${locale === 'zh' ? '概览' : 'Overview'}' },
        { value: 'tokens', label: '${locale === 'zh' ? '令牌' : 'Tokens'}' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotionControl = pickReactComponent(TuffexReact, 'TxMotionControl')
      return React.createElement(TxMotionControl, {
        variant: 'tab-bar',
        items: [
          { value: 'overview', label: locale === 'zh' ? '概览' : 'Overview' },
          { value: 'tokens', label: locale === 'zh' ? '令牌' : 'Tokens' },
        ],
      })
    },
  },

  'motion-dock': {
    reactCode: locale => `import { TxMotionDock } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionDockDemo() {
  return (
    <TxMotionDock
      items={[
        { id: 'home', label: '${locale === 'zh' ? '主页' : 'Home'}' },
        { id: 'search', label: '${locale === 'zh' ? '搜索' : 'Search'}' },
        { id: 'settings', label: '${locale === 'zh' ? '设置' : 'Settings'}' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotionDock = pickReactComponent(TuffexReact, 'TxMotionDock')
      return React.createElement(TxMotionDock, {
        items: [
          { id: 'home', label: locale === 'zh' ? '主页' : 'Home' },
          { id: 'search', label: locale === 'zh' ? '搜索' : 'Search' },
          { id: 'settings', label: locale === 'zh' ? '设置' : 'Settings' },
        ],
      })
    },
  },

  'motion-form': {
    reactCode: locale => `import { TxMotionForm } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionFormDemo() {
  return (
    <TxMotionForm
      variant="floating-label-input"
      label="${locale === 'zh' ? '邮箱地址' : 'Email'}"
      placeholder="you@example.com"
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotionForm = pickReactComponent(TuffexReact, 'TxMotionForm')
      return React.createElement(TxMotionForm, {
        variant: 'floating-label-input',
        label: locale === 'zh' ? '邮箱地址' : 'Email',
        placeholder: 'you@example.com',
      })
    },
  },

  'motion-loader': {
    reactCode: locale => `import { TxMotionLoader } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionLoaderDemo() {
  return <TxMotionLoader variant="classic-spinner" size="md" label="${locale === 'zh' ? '正在加载工作区' : 'Loading workspace'}" />
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotionLoader = pickReactComponent(TuffexReact, 'TxMotionLoader')
      return React.createElement(TxMotionLoader, {
        variant: 'classic-spinner',
        size: 'md',
        label: locale === 'zh' ? '正在加载工作区' : 'Loading workspace',
      })
    },
  },

  'motion-metric': {
    reactCode: locale => `import { TxMotionMetric } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionMetricDemo() {
  return (
    <TxMotionMetric
      variant="m-progress-piano"
      data={{ title: '${locale === 'zh' ? '完成率' : 'Completion'}', value: 72, target: 100, unit: '%' }}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotionMetric = pickReactComponent(TuffexReact, 'TxMotionMetric')
      return React.createElement(TxMotionMetric, {
        variant: 'm-progress-piano',
        data: { title: locale === 'zh' ? '完成率' : 'Completion', value: 72, target: 100, unit: '%' },
      })
    },
  },

  'motion-text': {
    reactCode: locale => `import { TxMotionText } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionTextDemo() {
  return <TxMotionText variant="txt-blurup-word" text="${locale === 'zh' ? 'TuffEx 动效排版' : 'TuffEx Motion Typography'}" />
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotionText = pickReactComponent(TuffexReact, 'TxMotionText')
      return React.createElement(TxMotionText, {
        variant: 'txt-blurup-word',
        text: locale === 'zh' ? 'TuffEx 动效排版' : 'TuffEx Motion Typography',
      })
    },
  },

  'motion-transition': {
    reactCode: locale => `import { TxMotionTransition } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MotionTransitionDemo() {
  return (
    <TxMotionTransition variant="cross-fade" value="panel-a">
      <div style={{ padding: 12 }}>${locale === 'zh' ? '交叉淡入面板' : 'Revealed panel'}</div>
    </TxMotionTransition>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMotionTransition = pickReactComponent(TuffexReact, 'TxMotionTransition')
      return React.createElement(
        TxMotionTransition,
        { variant: 'cross-fade', value: 'panel-a' },
        React.createElement('div', { style: { padding: 12 } }, locale === 'zh' ? '交叉淡入面板' : 'Revealed panel'),
      )
    },
  },

  'paper-crumple': {
    reactCode: () => `import { TxPaperCrumple } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function PaperCrumpleDemo() {
  return <TxPaperCrumple releaseMode="creased" width={260} height={190} style={{ height: 260 }} />
}`,
    renderReact: (React, TuffexReact) => {
      const TxPaperCrumple = pickReactComponent(TuffexReact, 'TxPaperCrumple')
      return React.createElement(TxPaperCrumple, {
        releaseMode: 'creased',
        width: 260,
        height: 190,
        style: { height: 260, width: '100%' },
      })
    },
  },

  'physics-motion': {
    reactCode: () => `import { TxPhysicsMotion } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function PhysicsMotionDemo() {
  return <TxPhysicsMotion variant="anim-card-peel" trigger="click" />
}`,
    renderReact: (React, TuffexReact) => {
      const TxPhysicsMotion = pickReactComponent(TuffexReact, 'TxPhysicsMotion')
      return React.createElement(TxPhysicsMotion, {
        variant: 'anim-card-peel',
        trigger: 'click',
      })
    },
  },

  transition: {
    reactCode: locale => `import { useState } from 'react'
import { TxButton, TxTransition } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function TransitionDemo() {
  const [show, setShow] = useState(true)
  return (
    <div className="tuff-demo-stack">
      <TxButton onClick={() => setShow(v => !v)}>${locale === 'zh' ? '切换显隐' : 'Toggle'}</TxButton>
      <TxTransition show={show} preset="fade">
        <div style={{ padding: 12 }}>${locale === 'zh' ? '平滑过渡面板' : 'Transitioning panel'}</div>
      </TxTransition>
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const TxTransition = pickReactComponent(TuffexReact, 'TxTransition')
      function Demo() {
        const [show, setShow] = React.useState(true)
        return React.createElement(
          'div',
          { className: 'tuff-fw-stage__stack' },
          React.createElement(TxButton, { onClick: () => setShow(v => !v) }, locale === 'zh' ? '切换显隐' : 'Toggle'),
          React.createElement(
            TxTransition,
            { show, preset: 'fade' },
            React.createElement('div', { style: { padding: 12 } }, locale === 'zh' ? '平滑过渡面板' : 'Transitioning panel'),
          ),
        )
      }
      return React.createElement(Demo)
    },
  },
}
