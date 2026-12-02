import type { ReactComponentManifestEntry } from '../../manifest'

/**
 * 18-module manifest of the Pro Suite Motion, Transition, Cards & Interactive Visual
 * native React ports. Matches `tuffex-core/compat`.
 */
export const PRO_MOTION_REACT_MANIFEST: Readonly<Record<string, ReactComponentManifestEntry>> = {
  // Tier A (3)
  'motion-loader': {
    id: 'motion-loader',
    exports: ['TxMotionLoader'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxMotionLoader variant="classic-spinner" size="md" label="Loading workspace" />`,
  },
  'motion-metric': {
    id: 'motion-metric',
    exports: ['TxMotionMetric'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxMotionMetric variant="m-progress-piano" data={{ title: 'Completion', value: 72, target: 100, unit: '%' }} />`,
  },
  'motion-text': {
    id: 'motion-text',
    exports: ['TxMotionText'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxMotionText variant="txt-blurup-word" text="TuffEx Motion Typography" />`,
  },

  // Tier B (4)
  'device-mockup': {
    id: 'device-mockup',
    exports: ['TxDeviceMockup'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxDeviceMockup device="iphone-17-pro" title="Mobile Preview"><div>App content</div></TxDeviceMockup>`,
  },
  'motion-button': {
    id: 'motion-button',
    exports: ['TxMotionButton'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxMotionButton variant="magnetic" label="Launch action" />`,
  },
  'motion-control': {
    id: 'motion-control',
    exports: ['TxMotionControl'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxMotionControl variant="tab-bar" items={[{ value: 'overview', label: 'Overview' }, { value: 'tokens', label: 'Tokens' }]} />`,
  },
  'motion-dock': {
    id: 'motion-dock',
    exports: ['TxMotionDock'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxMotionDock items={[{ id: 'home', label: 'Home' }, { id: 'search', label: 'Search' }, { id: 'settings', label: 'Settings' }]} />`,
  },

  // Tier C (7)
  'card-spread': {
    id: 'card-spread',
    exports: ['TxCardSpread'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxCardSpread variant="card-arc-5" items={[{ id: '1', title: 'Alpha' }, { id: '2', title: 'Beta' }, { id: '3', title: 'Gamma' }]} />`,
  },
  'carousel-3d': {
    id: 'carousel-3d',
    exports: ['TxCarousel3D'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxCarousel3D variant="card-carousel" items={[{ id: 'a', title: 'Slide A' }, { id: 'b', title: 'Slide B' }, { id: 'c', title: 'Slide C' }]} />`,
  },
  'data-mosaic': {
    id: 'data-mosaic',
    exports: ['TxDataMosaic'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxDataMosaic source="fluid" palette="aurora" cell={22} aspectRatio="16 / 9" />`,
  },
  'deployment-deck': {
    id: 'deployment-deck',
    exports: ['TxDeploymentDeck'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxDeploymentDeck stages={[{ id: 'init', title: 'Initializing', status: 'success', duration: 2.1 }, { id: 'build', title: 'Building', status: 'running', progress: 0.65, log: 'Compiling...' }]} />`,
  },
  'flip-book': {
    id: 'flip-book',
    exports: ['TxFlipBook'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxFlipBook pages={[{ id: 'p1', title: 'Cover', body: 'Introduction' }, { id: 'p2', title: 'Chapter 1', body: 'Details' }]} />`,
  },
  'fold-page': {
    id: 'fold-page',
    exports: ['TxFoldPage', 'TxFoldCorner'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxFoldPage panels={[{ id: 'a', title: 'Panel A', content: 'Front' }, { id: 'b', title: 'Panel B', content: 'Back' }]} />`,
  },
  'paper-crumple': {
    id: 'paper-crumple',
    exports: ['TxPaperCrumple'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxPaperCrumple releaseMode="creased" width={260} height={200} />`,
  },

  // Tier D (6)
  'flip-overlay': {
    id: 'flip-overlay',
    exports: ['TxFlipOverlay'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxFlipOverlay open={false} ariaLabel="Detail dialog"><div>Expanded content</div></TxFlipOverlay>`,
  },
  'motion': {
    id: 'motion',
    exports: ['TxMotion'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxMotion variant="fade-in-up" trigger="in-view"><div>Animated block</div></TxMotion>`,
  },
  'motion-form': {
    id: 'motion-form',
    exports: ['TxMotionForm'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxMotionForm variant="floating-label-input" label="Email" placeholder="you@example.com" />`,
  },
  'motion-transition': {
    id: 'motion-transition',
    exports: ['TxMotionTransition'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxMotionTransition variant="cross-fade" value="panel-a"><div>Revealed panel</div></TxMotionTransition>`,
  },
  'physics-motion': {
    id: 'physics-motion',
    exports: ['TxPhysicsMotion'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxPhysicsMotion variant="anim-card-peel" trigger="click" />`,
  },
  'transition': {
    id: 'transition',
    exports: [
      'TxTransition',
      'TxTransitionFade',
      'TxTransitionPush',
      'TxTransitionRebound',
      'TxTransitionSlideFade',
      'TxTransitionSmoothSize',
    ],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxTransition show preset="fade"><div>Transitioning panel</div></TxTransition>`,
  },
}
