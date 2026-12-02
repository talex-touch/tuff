import type { ShowcaseLocale, WcShowcasePart } from './types'

interface ProWcSample {
  /** The tag the live stage waits for before it mounts the markup. */
  tag: string
  markup: Readonly<Record<ShowcaseLocale, string>>
}

/** Markup of the Web Components showcase of every Pro Suite module, keyed by module id. */
const PRO_WC_SAMPLES: Readonly<Record<string, ProWcSample>> = {
  'allocation-bar': {
    tag: 'tx-allocation-bar',
    markup: {
      en: `<tx-allocation-bar
  value="van"
  detail
  aria-label="Inventory value by flavor"
  segments='[
    {"key":"van","label":"Vanilla","short":"VAN","percent":72.5,"amount":"$51,785","description":"Contribution snapshot across current inventory value. Selecting a segment changes the inspected group without moving the card."},
    {"key":"choc","label":"Chocolate","short":"CHOC","percent":22.8,"amount":"$16,278","description":"The second position, swinging with the season."},
    {"key":"mint","label":"Mint","short":"MINT","percent":4.7,"amount":"$3,357","description":"The tail share, mostly limited runs."}
  ]'
></tx-allocation-bar>`,
      zh: `<tx-allocation-bar
  value="van"
  detail
  aria-label="各口味库存价值占比"
  segments='[
    {"key":"van","label":"香草","short":"VAN","percent":72.5,"amount":"$51,785","description":"当前库存价值的贡献快照。切换分段只换检查对象，卡片不跳。"},
    {"key":"choc","label":"巧克力","short":"CHOC","percent":22.8,"amount":"$16,278","description":"第二大持仓，随季节波动。"},
    {"key":"mint","label":"薄荷","short":"MINT","percent":4.7,"amount":"$3,357","description":"尾部份额，主要来自限定口味。"}
  ]'
></tx-allocation-bar>`,
    },
  },
  'auto-sizer': {
    tag: 'tx-auto-sizer',
    markup: {
      en: `<tx-auto-sizer height width="false" duration-ms="250" style="display: block; max-width: 420px; padding: 12px; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <div style="font-weight: 600; margin-bottom: 8px">Tab A</div>
  <div style="color: var(--tx-text-color-secondary)">Short content.</div>
</tx-auto-sizer>`,
      zh: `<tx-auto-sizer height width="false" duration-ms="250" style="display: block; max-width: 420px; padding: 12px; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <div style="font-weight: 600; margin-bottom: 8px">标签页 A</div>
  <div style="color: var(--tx-text-color-secondary)">简短内容。</div>
</tx-auto-sizer>`,
    },
  },
  'base-anchor': {
    tag: 'tx-base-anchor',
    markup: {
      en: `<tx-base-anchor placement="bottom-start" show-arrow>
  <tx-button slot="reference">Click</tx-button>
  <div style="width: 220px">Popover content with anchor-positioned motion and a placement-following arrow.</div>
</tx-base-anchor>`,
      zh: `<tx-base-anchor placement="bottom-start" show-arrow>
  <tx-button slot="reference">点击</tx-button>
  <div style="width: 220px">锚点定位弹出内容，箭头会跟随浮层位置自动校准。</div>
</tx-base-anchor>`,
    },
  },
  'base-surface': {
    tag: 'tx-base-surface',
    markup: {
      en: `<div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; padding: 20px; border-radius: 16px; background: linear-gradient(135deg, #e0e7ff, #fce7f3 55%, #fef3c7)">
  <tx-base-surface mode="pure" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">pure</div>
  </tx-base-surface>
  <tx-base-surface mode="blur" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">blur</div>
  </tx-base-surface>
  <tx-base-surface mode="refraction" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">refraction</div>
  </tx-base-surface>
</div>`,
      zh: `<div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; padding: 20px; border-radius: 16px; background: linear-gradient(135deg, #e0e7ff, #fce7f3 55%, #fef3c7)">
  <tx-base-surface mode="pure" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">pure</div>
  </tx-base-surface>
  <tx-base-surface mode="blur" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">blur</div>
  </tx-base-surface>
  <tx-base-surface mode="refraction" flow-light="rim" radius="14" style="display: grid; height: 96px">
    <div style="padding: 12px 14px; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace">refraction</div>
  </tx-base-surface>
</div>`,
    },
  },
  'border-beam': {
    tag: 'tx-border-beam',
    markup: {
      en: `<tx-border-beam theme="auto" border-radius="16" style="display: inline-block">
  <tx-card radius="16" padding="24" shadow="none" style="width: 220px">
    <strong>Syncing workspace</strong>
    <div style="font-size: 12px; color: var(--tx-text-color-secondary)">Uploading 24 changed files</div>
  </tx-card>
</tx-border-beam>`,
      zh: `<tx-border-beam theme="auto" border-radius="16" style="display: inline-block">
  <tx-card radius="16" padding="24" shadow="none" style="width: 220px">
    <strong>正在同步工作区</strong>
    <div style="font-size: 12px; color: var(--tx-text-color-secondary)">正在上传 24 个变更文件</div>
  </tx-card>
</tx-border-beam>`,
    },
  },
  'card-spread': {
    tag: 'tx-card-spread',
    markup: {
      en: `<tx-card-spread variant="card-arc-5" value="0" size="sm" colorful
  aria-label="Original cards" expand-label="Expand cards" collapse-label="Collapse cards"
  items='[{"id":"c1","title":"Original card 1","description":"Lake study"},{"id":"c2","title":"Original card 2","description":"Ridge line"},{"id":"c3","title":"Original card 3","description":"Valley light"},{"id":"c4","title":"Original card 4","description":"Coastal mist"},{"id":"c5","title":"Original card 5","description":"Night sky"}]'></tx-card-spread>`,
      zh: `<tx-card-spread variant="card-arc-5" value="0" size="sm" colorful
  aria-label="原创卡片" expand-label="展开卡片" collapse-label="收起卡片"
  items='[{"id":"c1","title":"手绘卡片 1","description":"湖畔写生"},{"id":"c2","title":"手绘卡片 2","description":"山脊线"},{"id":"c3","title":"手绘卡片 3","description":"山谷光影"},{"id":"c4","title":"手绘卡片 4","description":"海岸薄雾"},{"id":"c5","title":"手绘卡片 5","description":"夜空"}]'></tx-card-spread>`,
    },
  },
  'carousel-3d': {
    tag: 'tx-carousel-3d',
    markup: {
      en: `<tx-carousel-3d variant="card-cover-flow" value="2" size="sm"
  aria-label="Original landscapes" previous-label="Previous" next-label="Next" item-label="Original landscape" timeline-label="Timeline"
  items='[{"id":0,"title":"Lake at dawn","date":"Today","description":"Original landscape 1"},{"id":1,"title":"Forest path","date":"Yesterday","description":"Original landscape 2"},{"id":2,"title":"Valley sunset","date":"Last week","description":"Original landscape 3"},{"id":3,"title":"Ridge at dusk","date":"Last month","description":"Original landscape 4"},{"id":4,"title":"Coastal mist","date":"Last year","description":"Original landscape 5"}]'></tx-carousel-3d>`,
      zh: `<tx-carousel-3d variant="card-cover-flow" value="2" size="sm"
  aria-label="原创景物" previous-label="上一项" next-label="下一项" item-label="原创景物" timeline-label="时间轴"
  items='[{"id":0,"title":"湖边晨光","date":"今天","description":"原创景物 1"},{"id":1,"title":"林间小径","date":"昨天","description":"原创景物 2"},{"id":2,"title":"山谷落日","date":"上周","description":"原创景物 3"},{"id":3,"title":"暮色山脊","date":"上月","description":"原创景物 4"},{"id":4,"title":"海岸薄雾","date":"去年","description":"原创景物 5"}]'></tx-carousel-3d>`,
    },
  },
  charts: {
    tag: 'tx-line-chart',
    markup: {
      en: `<tx-line-chart height="260" y-axis-name="Count" categories='["Mon","Tue","Wed","Thu","Fri","Sat","Sun"]' series='[{"name":"Installs","data":[420,468,512,494,548,610,586],"area":true},{"name":"Sessions","data":[820,932,901,934,1290,1330,1320]}]'></tx-line-chart>
<tx-pie-chart height="260" donut="60" center-label="Traffic share" unit="views" data='[{"name":"Docs","value":4820},{"name":"Blog","value":3160},{"name":"Store","value":2140},{"name":"Pricing","value":980},{"name":"Other","value":640}]'></tx-pie-chart>`,
      zh: `<tx-line-chart height="260" y-axis-name="次数" categories='["周一","周二","周三","周四","周五","周六","周日"]' series='[{"name":"新增安装","data":[420,468,512,494,548,610,586],"area":true},{"name":"会话数","data":[820,932,901,934,1290,1330,1320]}]'></tx-line-chart>
<tx-pie-chart height="260" donut="60" center-label="访问占比" unit="次" data='[{"name":"文档","value":4820},{"name":"博客","value":3160},{"name":"商店","value":2140},{"name":"定价","value":980},{"name":"其他","value":640}]'></tx-pie-chart>`,
    },
  },
  'code-editor': {
    tag: 'tx-code-editor',
    markup: {
      en: `<div style="display: grid; gap: 16px">
  <tx-code-editor language="json" placeholder="JSON config" value='{"name":"Tuffex","version":1,"features":["lint","format","search"]}'></tx-code-editor>
  <tx-code-editor language="yaml" placeholder="YAML config" value="name: Tuffex
version: 1
features:
  - lint
  - format
  - search
"></tx-code-editor>
</div>`,
      zh: `<div style="display: grid; gap: 16px">
  <tx-code-editor language="json" placeholder="JSON 配置" value='{"name":"Tuffex","version":1,"features":["lint","format","search"]}'></tx-code-editor>
  <tx-code-editor language="yaml" placeholder="YAML 配置" value="name: Tuffex
version: 1
features:
  - lint
  - format
  - search
"></tx-code-editor>
</div>`,
    },
  },
  'command-palette': {
    tag: 'tx-command-palette',
    markup: {
      en: `<tx-button variant="primary">Open command palette</tx-button>
<tx-command-palette open="false" placeholder="Search commands, plugins, or settings..." empty-text="No matching commands" max-height="280" commands='[
  {"id":"search-files","title":"Search Files","description":"Find local files across Documents, Downloads, and Desktop","keywords":["file","finder","everything"],"icon":"i-carbon-search","shortcut":"⌘ K"},
  {"id":"quick-note","title":"Save Quick Note","description":"Save clipboard text into the snippets library","keywords":["snippet","note","clipboard"],"icon":"i-carbon-notebook","shortcut":"⌘ ⇧ N"},
  {"id":"browser-open","title":"Open In Browser","description":"Open the typed URL in the default browser","keywords":["url","link","browser"],"icon":"i-carbon-launch","shortcut":"⌘ ↵"},
  {"id":"sync-settings","title":"Sync Settings","description":"Open account sync and device management","keywords":["sync","account","device"],"icon":"i-carbon-cloud","shortcut":"⌘ ,"},
  {"id":"locked-admin","title":"Admin Script","description":"Requires administrator permission before running","keywords":["admin","shell","script"],"icon":"i-carbon-locked","shortcut":"⌘ ⇧ S","disabled":true}
]'></tx-command-palette>`,
      zh: `<tx-button variant="primary">打开命令面板</tx-button>
<tx-command-palette open="false" placeholder="搜索命令、插件或设置..." empty-text="没有匹配的命令" max-height="280" commands='[
  {"id":"search-files","title":"搜索文件","description":"在文档、下载和桌面中查找本地文件","keywords":["file","finder","everything","文件"],"icon":"i-carbon-search","shortcut":"⌘ K"},
  {"id":"quick-note","title":"保存快速笔记","description":"把当前剪贴板文本保存到片段库","keywords":["snippet","note","clipboard","片段"],"icon":"i-carbon-notebook","shortcut":"⌘ ⇧ N"},
  {"id":"browser-open","title":"用浏览器打开","description":"使用默认浏览器打开输入的 URL","keywords":["url","link","browser","网页"],"icon":"i-carbon-launch","shortcut":"⌘ ↵"},
  {"id":"sync-settings","title":"同步设置","description":"打开账户同步与设备管理","keywords":["sync","account","device","同步"],"icon":"i-carbon-cloud","shortcut":"⌘ ,"},
  {"id":"locked-admin","title":"管理员脚本","description":"需要管理员权限后才能运行","keywords":["admin","shell","script","权限"],"icon":"i-carbon-locked","shortcut":"⌘ ⇧ S","disabled":true}
]'></tx-command-palette>`,
    },
  },
  'corner-overlay': {
    tag: 'tx-corner-overlay',
    markup: {
      en: `<tx-corner-overlay placement="bottom-right" offset-x="-2" offset-y="-2">
  <span style="display: inline-flex; width: 44px; height: 44px; align-items: center; justify-content: center; border-radius: 999px; background: var(--tx-color-primary); color: #fff; font-size: 13px; font-weight: 700">TD</span>
  <span slot="overlay" style="display: block; width: 12px; height: 12px; border: 2px solid var(--tx-bg-color); border-radius: 999px; background: #22c55e"></span>
</tx-corner-overlay>
<tx-corner-overlay placement="top-right" offset-x="-4" offset-y="-4">
  <span style="display: inline-flex; width: 44px; height: 44px; align-items: center; justify-content: center; border-radius: 999px; background: var(--tx-fill-color-dark, #dcdfe6); color: var(--tx-text-color-primary); font-size: 13px; font-weight: 700">NX</span>
  <span slot="overlay" style="display: inline-flex; padding: 2px; border-radius: 999px; background: var(--tx-bg-color); color: var(--tx-color-primary); box-shadow: 0 1px 6px rgba(0, 0, 0, 0.12); font-size: 18px"><tx-icon name="i-carbon-checkmark-filled"></tx-icon></span>
</tx-corner-overlay>`,
      zh: `<tx-corner-overlay placement="bottom-right" offset-x="-2" offset-y="-2">
  <span style="display: inline-flex; width: 44px; height: 44px; align-items: center; justify-content: center; border-radius: 999px; background: var(--tx-color-primary); color: #fff; font-size: 13px; font-weight: 700">TD</span>
  <span slot="overlay" style="display: block; width: 12px; height: 12px; border: 2px solid var(--tx-bg-color); border-radius: 999px; background: #22c55e"></span>
</tx-corner-overlay>
<tx-corner-overlay placement="top-right" offset-x="-4" offset-y="-4">
  <span style="display: inline-flex; width: 44px; height: 44px; align-items: center; justify-content: center; border-radius: 999px; background: var(--tx-fill-color-dark, #dcdfe6); color: var(--tx-text-color-primary); font-size: 13px; font-weight: 700">NX</span>
  <span slot="overlay" style="display: inline-flex; padding: 2px; border-radius: 999px; background: var(--tx-bg-color); color: var(--tx-color-primary); box-shadow: 0 1px 6px rgba(0, 0, 0, 0.12); font-size: 18px"><tx-icon name="i-carbon-checkmark-filled"></tx-icon></span>
</tx-corner-overlay>`,
    },
  },
  'crystalized-ball': {
    tag: 'tx-crystalized-ball',
    markup: {
      en: `<tx-crystalized-ball preset="plasma" motion="rise" style="display: block; height: 240px; border-radius: 14px"></tx-crystalized-ball>`,
      zh: `<tx-crystalized-ball preset="plasma" motion="rise" style="display: block; height: 240px; border-radius: 14px"></tx-crystalized-ball>`,
    },
  },
  'data-mosaic': {
    tag: 'tx-data-mosaic',
    markup: {
      en: `<tx-data-mosaic source="globe" cell="16" accents="3" radius="16" aspect-ratio="4 / 3"
  aria-label="A turning globe made of numbered tiles" style="display: block; width: 320px"></tx-data-mosaic>`,
      zh: `<tx-data-mosaic source="globe" cell="16" accents="3" radius="16" aspect-ratio="4 / 3"
  aria-label="数字方格组成的旋转地球" style="display: block; width: 320px"></tx-data-mosaic>`,
    },
  },
  'deployment-deck': {
    tag: 'tx-deployment-deck',
    markup: {
      en: `<tx-deployment-deck active-index="1" stages='[
  {"id":"build","title":"Build bundle","status":"success","duration":4.2},
  {"id":"edge","title":"Deploying to edge","status":"running","progress":0.92,"log":"EDGE 92%"}
]'></tx-deployment-deck>`,
      zh: `<tx-deployment-deck active-index="1" stages='[
  {"id":"build","title":"构建产物","status":"success","duration":4.2},
  {"id":"edge","title":"边缘节点部署","status":"running","progress":0.92,"log":"EDGE 92%"}
]'></tx-deployment-deck>`,
    },
  },
  'device-mockup': {
    tag: 'tx-device-mockup',
    markup: {
      en: `<tx-device-mockup device="iphone-17-pro" finish="titanium" shadow="elevated" fit="contain" max-height="372" show-status-bar show-cutout status-bar-theme="dark" status-bar-time="9:41" animated>
  <div style="height: 100%; box-sizing: border-box; padding: 72px 24px 24px; background: #0f172a; color: #f8fafc">
    <small>Tuff Workspace</small>
    <h3>99.8% uptime</h3>
    <p>3 builds running · last deploy 4 min ago</p>
  </div>
</tx-device-mockup>`,
      zh: `<tx-device-mockup device="iphone-17-pro" finish="titanium" shadow="elevated" fit="contain" max-height="372" show-status-bar show-cutout status-bar-theme="dark" status-bar-time="9:41" animated>
  <div style="height: 100%; box-sizing: border-box; padding: 72px 24px 24px; background: #0f172a; color: #f8fafc">
    <small>Tuff 工作区</small>
    <h3>可用率 99.8%</h3>
    <p>3 个构建进行中 · 4 分钟前部署</p>
  </div>
</tx-device-mockup>`,
    },
  },
  'diff-table': {
    tag: 'tx-diff-table',
    markup: {
      en: `<tx-diff-table play="auto" stage-delays='[800,1000,1000]' selectable footer hint="Click changed rows to toggle" columns='[{"key":"flavor","title":"Flavor","width":"34%"},{"key":"category","title":"Category","width":"30%"},{"key":"supplier","title":"Supplier","width":"36%","strikeOnRemove":true}]' rows='[
  {"key":"rocky-road","change":"removed","data":{"flavor":"Rocky Road","category":"Classic","supplier":"aurora-scoops"}},
  {"key":"bubblegum","change":"removed","data":{"flavor":"Bubblegum","category":"Retro","supplier":"kumo-creamery"}},
  {"key":"mint-chip","data":{"flavor":"Mint Chip","category":"Classic","supplier":"maple-orbit"}},
  {"key":"pistachio","change":"added","data":{"flavor":"Pistachio","category":"Seasonal","supplier":"maple-orbit"}}
]'>
  <span slot="title">Proposed menu cleanup</span>
</tx-diff-table>`,
      zh: `<tx-diff-table play="auto" stage-delays='[800,1000,1000]' selectable footer hint="点选变更行可切换是否采纳" columns='[{"key":"flavor","title":"口味","width":"34%"},{"key":"category","title":"分类","width":"30%"},{"key":"supplier","title":"供应商","width":"36%","strikeOnRemove":true}]' rows='[
  {"key":"rocky-road","change":"removed","data":{"flavor":"Rocky Road","category":"经典","supplier":"aurora-scoops"}},
  {"key":"bubblegum","change":"removed","data":{"flavor":"Bubblegum","category":"复古","supplier":"kumo-creamery"}},
  {"key":"mint-chip","data":{"flavor":"Mint Chip","category":"经典","supplier":"maple-orbit"}},
  {"key":"pistachio","change":"added","data":{"flavor":"Pistachio","category":"季节限定","supplier":"maple-orbit"}}
]'>
  <span slot="title">提议的菜单精简</span>
</tx-diff-table>`,
    },
  },
  'distortion-wave': {
    tag: 'tx-distortion-wave',
    markup: {
      en: `<tx-distortion-wave type="vertical" palette="colorful" corner-radius="24" style="display: block; width: min(360px, 100%); border-radius: 24px; overflow: hidden">
  <div style="padding: 26px 20px 84px; text-align: center; background: var(--tx-bg-color-overlay, var(--tx-bg-color))">
    <p>Sending to <strong>Maya Chen</strong></p>
    <p style="font-size: 28px; font-weight: 600">$1,250.00</p>
    <p>From: Everyday ·· 4821 · Arrives: In seconds</p>
    <p>Fee: Free · Note: Studio rent</p>
  </div>
  <div slot="revealed" style="padding: 26px 20px 84px; text-align: center; background: var(--tx-bg-color-overlay, var(--tx-bg-color))">
    <p>Sent to <strong>Maya Chen</strong></p>
    <p style="font-size: 28px; font-weight: 600">$1,250.00</p>
    <p>From: Everyday ·· 4821 · Arrived: Just now</p>
    <p>Fee: Free · Note: Studio rent</p>
  </div>
  <div slot="overlay" style="display: flex; align-items: flex-end; height: 100%; padding: 20px; box-sizing: border-box">
    <tx-button variant="primary" block>Confirm</tx-button>
  </div>
</tx-distortion-wave>`,
      zh: `<tx-distortion-wave type="vertical" palette="colorful" corner-radius="24" style="display: block; width: min(360px, 100%); border-radius: 24px; overflow: hidden">
  <div style="padding: 26px 20px 84px; text-align: center; background: var(--tx-bg-color-overlay, var(--tx-bg-color))">
    <p>转账给 <strong>林语汐 · Maya Chen</strong></p>
    <p style="font-size: 28px; font-weight: 600">$1,250.00</p>
    <p>付款账户：日常账户 ·· 4821 · 到账速度：秒级到账</p>
    <p>手续费：免费 · 备注：工作室租金</p>
  </div>
  <div slot="revealed" style="padding: 26px 20px 84px; text-align: center; background: var(--tx-bg-color-overlay, var(--tx-bg-color))">
    <p>已转账给 <strong>林语汐 · Maya Chen</strong></p>
    <p style="font-size: 28px; font-weight: 600">$1,250.00</p>
    <p>付款账户：日常账户 ·· 4821 · 到账时间：刚刚</p>
    <p>手续费：免费 · 备注：工作室租金</p>
  </div>
  <div slot="overlay" style="display: flex; align-items: flex-end; height: 100%; padding: 20px; box-sizing: border-box">
    <tx-button variant="primary" block>确认转账</tx-button>
  </div>
</tx-distortion-wave>`,
    },
  },
  'edge-fade-mask': {
    tag: 'tx-edge-fade-mask',
    markup: {
      en: `<div style="width: 420px; max-width: 100%; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <tx-edge-fade-mask size="32" style="display: grid; height: 220px">
    <div style="padding: 14px 16px; line-height: 1.7; color: var(--tx-text-color-secondary)">
      <div style="font-weight: 600; color: var(--tx-text-color); margin-bottom: 8px">Scrollable Content</div>
      The fade appears only when there is hidden content above or below the viewport.
      <div style="height: 12px"></div>
      This keeps scrolling blocks visually soft instead of hard-clipped at boundaries.
      <div style="height: 12px"></div>
      Keep your own border, radius, and background styles on the wrapper.
      <div style="height: 180px"></div>
      End
    </div>
  </tx-edge-fade-mask>
</div>`,
      zh: `<div style="width: 420px; max-width: 100%; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <tx-edge-fade-mask size="32" style="display: grid; height: 220px">
    <div style="padding: 14px 16px; line-height: 1.7; color: var(--tx-text-color-secondary)">
      <div style="font-weight: 600; color: var(--tx-text-color); margin-bottom: 8px">可滚动内容</div>
      当容器顶部/底部还有可滚动内容时，会自动显示渐隐遮罩。
      <div style="height: 12px"></div>
      这可以缓解内容在边缘被硬裁切带来的突兀感，提升滚动区域的视觉连续性。
      <div style="height: 12px"></div>
      组件外层仍然可以保留你自己的圆角、边框和背景。
      <div style="height: 180px"></div>
      结束
    </div>
  </tx-edge-fade-mask>
</div>`,
    },
  },
  'flip-book': {
    tag: 'tx-flip-book',
    markup: {
      en: `<tx-flip-book mode="book" value="1" size="sm" padding="14" image-radius="8" crease-opacity="20" aria-label="Original paper studies"
  labels='{"previous":"Previous","next":"Next","settings":"Book settings","padding":"Image padding","imageRadius":"Image radius","creaseOpacity":"Crease opacity","paperColor":"Paper color","shadowIntensity":"Shadow intensity","intro":"Replay opening flips"}'
  pages='[{"id":0,"title":"Page 1","content":"Morning light from the left warms the paper."},{"id":1,"title":"Page 2","content":"Pencil first: the ridge line, the sky left blank."},{"id":2,"title":"Page 3","content":"Watercolor in layers, each one left to dry."},{"id":3,"title":"Page 4","content":"The shadow in the crease runs deeper than expected."},{"id":4,"title":"Page 5","content":"The last page is saved for quick notes."},{"id":5,"title":"Page 6","content":"Closed again, the edges already soft with use."}]'></tx-flip-book>`,
      zh: `<tx-flip-book mode="book" value="1" size="sm" padding="14" image-radius="8" crease-opacity="20" aria-label="原创纸上研究"
  labels='{"previous":"上一页","next":"下一页","settings":"书页设置","padding":"图像留白","imageRadius":"图像圆角","creaseOpacity":"折痕不透明度","paperColor":"纸张颜色","shadowIntensity":"阴影范围","intro":"重放开场翻页"}'
  pages='[{"id":0,"title":"纸页 1","content":"晨光从左侧照进来，纸面泛着暖白。"},{"id":1,"title":"纸页 2","content":"铅笔先勾出山的轮廓，天空留白。"},{"id":2,"title":"纸页 3","content":"水彩一层层叠上去，每层都等它干透。"},{"id":3,"title":"纸页 4","content":"折痕处的阴影比想象中更深。"},{"id":4,"title":"纸页 5","content":"最后一页留给潦草的笔记。"},{"id":5,"title":"纸页 6","content":"合上本子，纸边已经起了毛。"}]'></tx-flip-book>`,
    },
  },
  'flip-overlay': {
    tag: 'tx-flip-overlay',
    markup: {
      en: `<tx-button variant="primary">Open Overlay</tx-button>
<tx-flip-overlay header-title="Detail View" header-desc="Header supports title, description, and default round close button.">
  <p>The content flips in from the trigger, ideal for previews or detail views.</p>
</tx-flip-overlay>`,
      zh: `<tx-button variant="primary">打开 Overlay</tx-button>
<tx-flip-overlay header-title="详情视图" header-desc="头部支持标题、副标题和默认圆形关闭按钮。">
  <p>内容从触发源翻转展开，适合卡片详情或预览。</p>
</tx-flip-overlay>`,
    },
  },
  floating: {
    tag: 'tx-floating',
    markup: {
      en: `<tx-floating sensitivity="0.55" easing-factor="0.08" style="display: block; position: relative; max-width: 560px; height: 260px; overflow: hidden; border: 1px solid var(--tx-border-color-light); border-radius: 16px">
  <tx-floating-element depth="-0.06" style="position: absolute; right: 32px; bottom: 28px; width: 190px; height: 72px">
    <div style="width: 190px; box-sizing: border-box; padding: 14px; border-radius: 14px; background: var(--tx-fill-color-light)">
      <div style="height: 8px; border-radius: 999px; background: var(--tx-border-color)"></div>
      <div style="width: 72%; height: 8px; margin-top: 10px; border-radius: 999px; background: var(--tx-border-color)"></div>
      <div style="width: 46%; height: 8px; margin-top: 10px; border-radius: 999px; background: var(--tx-border-color)"></div>
    </div>
  </tx-floating-element>
  <tx-floating-element depth="0.14" style="position: absolute; top: 44px; right: 44px; width: 150px">
    <span style="display: inline-block; padding: 8px 11px; border: 1px solid var(--tx-border-color-light); border-radius: 999px; white-space: nowrap; color: var(--tx-color-primary); font-size: 12px; font-weight: 700">Pointer-aware</span>
  </tx-floating-element>
  <tx-floating-element depth="0.04" style="position: absolute; top: 78px; left: clamp(24px, 18%, 96px); width: min(78%, 360px)">
    <div style="padding: 20px; border: 1px solid var(--tx-border-color-light); border-radius: 16px; background: var(--tx-bg-color-overlay)">
      <div style="color: var(--tx-color-primary); font-size: 12px; font-weight: 700">Interaction layer</div>
      <strong style="display: block; margin-top: 10px">Elements ease by depth as the pointer moves</strong>
      <div style="margin-top: 8px; color: var(--tx-text-color-secondary); font-size: 13px">Useful for subtle parallax, status cards, and background accents.</div>
    </div>
  </tx-floating-element>
</tx-floating>`,
      zh: `<tx-floating sensitivity="0.55" easing-factor="0.08" style="display: block; position: relative; max-width: 560px; height: 260px; overflow: hidden; border: 1px solid var(--tx-border-color-light); border-radius: 16px">
  <tx-floating-element depth="-0.06" style="position: absolute; right: 32px; bottom: 28px; width: 190px; height: 72px">
    <div style="width: 190px; box-sizing: border-box; padding: 14px; border-radius: 14px; background: var(--tx-fill-color-light)">
      <div style="height: 8px; border-radius: 999px; background: var(--tx-border-color)"></div>
      <div style="width: 72%; height: 8px; margin-top: 10px; border-radius: 999px; background: var(--tx-border-color)"></div>
      <div style="width: 46%; height: 8px; margin-top: 10px; border-radius: 999px; background: var(--tx-border-color)"></div>
    </div>
  </tx-floating-element>
  <tx-floating-element depth="0.14" style="position: absolute; top: 44px; right: 44px; width: 150px">
    <span style="display: inline-block; padding: 8px 11px; border: 1px solid var(--tx-border-color-light); border-radius: 999px; white-space: nowrap; color: var(--tx-color-primary); font-size: 12px; font-weight: 700">指针响应</span>
  </tx-floating-element>
  <tx-floating-element depth="0.04" style="position: absolute; top: 78px; left: clamp(24px, 18%, 96px); width: min(78%, 360px)">
    <div style="padding: 20px; border: 1px solid var(--tx-border-color-light); border-radius: 16px; background: var(--tx-bg-color-overlay)">
      <div style="color: var(--tx-color-primary); font-size: 12px; font-weight: 700">交互层</div>
      <strong style="display: block; margin-top: 10px">鼠标移动时元素会按深度缓动</strong>
      <div style="margin-top: 8px; color: var(--tx-text-color-secondary); font-size: 13px">适合做轻量视差、状态卡片和背景装饰。</div>
    </div>
  </tx-floating-element>
</tx-floating>`,
    },
  },
  'flow-light': {
    tag: 'tx-flow-light',
    markup: {
      en: `<div style="position: relative; max-width: 220px; padding: 8px; overflow: hidden; border: 1px solid var(--tx-border-color-lighter, #ebeef5); border-radius: 14px; background: var(--tx-bg-color-overlay, #fff); font-size: 13px">
  <tx-flow-light variant="rim" colors='["#06b6d4","#14b8a6","#22c55e","#84cc16"]'></tx-flow-light>
  <div style="position: relative; padding: 7px 10px">New chat</div>
  <div style="position: relative; padding: 7px 10px">Rename</div>
  <div style="position: relative; padding: 7px 10px">Archive</div>
</div>`,
      zh: `<div style="position: relative; max-width: 220px; padding: 8px; overflow: hidden; border: 1px solid var(--tx-border-color-lighter, #ebeef5); border-radius: 14px; background: var(--tx-bg-color-overlay, #fff); font-size: 13px">
  <tx-flow-light variant="rim" colors='["#06b6d4","#14b8a6","#22c55e","#84cc16"]'></tx-flow-light>
  <div style="position: relative; padding: 7px 10px">新建对话</div>
  <div style="position: relative; padding: 7px 10px">重命名</div>
  <div style="position: relative; padding: 7px 10px">归档</div>
</div>`,
    },
  },
  'fold-page': {
    tag: 'tx-fold-page',
    markup: {
      en: `<tx-fold-page fold-style="gate" direction="horizontal" size="md"
  panels='[{"id":"surface","badge":"01 · Surface","title":"Refraction Base","subtitle":"Follows default refraction spec","content":"Each facet pairs TxBaseSurface specular highlights with crisp theme tokens."},{"id":"crease","badge":"02 · Lighting","title":"Crease Shading","subtitle":"Continuous angle-driven sheen","content":"Panels share exact 3D seam coordinates while bevel shading tracks fold angle."},{"id":"spring","badge":"03 · Physics","title":"Spring Momentum","subtitle":"Driven by shared stepSpring","content":"Pointer drags track live with rubberbanding and settle smoothly on release."}]'>
  <div slot="cover">
    <small>TUFFEX PRO · FOLD</small>
    <p><strong>Refraction Tri-Fold Brochure</strong></p>
    <p>Click or pull outward to open</p>
  </div>
</tx-fold-page>
<tx-fold-corner corner="bottom-right" trigger="hover-drag" size="lg">
  <div>
    <small>DRAFT #204</small>
    <p><strong>Tuff Workspace Manifest</strong></p>
    <p>Hover to curl the corner, or drag diagonally across the sheet to reveal the token.</p>
  </div>
  <div slot="under">
    <small>UNDERLAY · SECRET KEY</small>
    <p><strong>Signing Token Unlocked</strong></p>
    <code>tx_demo_fold_preview</code>
  </div>
</tx-fold-corner>`,
      zh: `<tx-fold-page fold-style="gate" direction="horizontal" size="md"
  panels='[{"id":"surface","badge":"01 · 折射材质","title":"琉光折射层","subtitle":"默认遵循 refraction 规范","content":"每张折页均内置 TxBaseSurface 琉光底板，支持暗色与高对比度自适应。"},{"id":"crease","badge":"02 · 折痕光影","title":"实时角度光照","subtitle":"随折叠角度连续明暗过渡","content":"面板间保持零错位 3D 接缝，并按正弦角度驱动高光与折痕阴影。"},{"id":"spring","badge":"03 · 物理手势","title":"阻尼惯性回弹","subtitle":"stepSpring 帧循环驱动","content":"拖拽超过 4px 即跟随指针，松手后按速度预测停靠，静止自动休眠。"}]'>
  <div slot="cover">
    <small>TUFFEX PRO · 折页</small>
    <p><strong>立体琉光折页卡片</strong></p>
    <p>点击或向两侧拉开查看三折内容</p>
  </div>
</tx-fold-page>
<tx-fold-corner corner="bottom-right" trigger="hover-drag" size="lg">
  <div>
    <small>DRAFT #204</small>
    <p><strong>Tuff 快捷键与命令行配置</strong></p>
    <p>悬停预览边角卷起，斜向拖拽或点击卡片即可掀起底层密钥卡片。</p>
  </div>
  <div slot="under">
    <small>底层令牌 · SECRET KEY</small>
    <p><strong>已解锁底层签名凭证</strong></p>
    <code>tx_demo_fold_preview</code>
  </div>
</tx-fold-corner>`,
    },
  },
  fusion: {
    tag: 'tx-fusion',
    markup: {
      en: `<tx-fusion trigger="hover" gap="54" duration="260" alpha="29" alpha-offset="-10">
  <div slot="a" style="padding: 10px 16px; border-radius: 999px; background: var(--tx-color-success, #67c23a); color: #fff">Synced</div>
  <div slot="b" role="img" aria-label="Done" style="display: grid; place-items: center; width: 40px; height: 40px; border-radius: 999px; background: var(--tx-color-success, #67c23a); color: #fff">✓</div>
</tx-fusion>`,
      zh: `<tx-fusion trigger="hover" gap="54" duration="260" alpha="29" alpha-offset="-10">
  <div slot="a" style="padding: 10px 16px; border-radius: 999px; background: var(--tx-color-success, #67c23a); color: #fff">已同步</div>
  <div slot="b" role="img" aria-label="完成" style="display: grid; place-items: center; width: 40px; height: 40px; border-radius: 999px; background: var(--tx-color-success, #67c23a); color: #fff">✓</div>
</tx-fusion>`,
    },
  },
  'fusion-surface': {
    tag: 'tx-fusion-surface',
    markup: {
      en: `<tx-fusion-surface radius="18" fillet="12" stroke="var(--tx-border-color-lighter)"
  buds='[{"id":"top","edge":"top","width":64,"height":24},{"id":"right","edge":"right","width":40,"height":24},{"id":"bottom","edge":"bottom","width":64,"height":24,"center":60},{"id":"left","edge":"left","width":40,"height":24,"open":false}]'>
  <div style="display: grid; place-items: center; width: 220px; height: 120px">Buds grow from every edge</div>
</tx-fusion-surface>`,
      zh: `<tx-fusion-surface radius="18" fillet="12" stroke="var(--tx-border-color-lighter)"
  buds='[{"id":"top","edge":"top","width":64,"height":24},{"id":"right","edge":"right","width":40,"height":24},{"id":"bottom","edge":"bottom","width":64,"height":24,"center":60},{"id":"left","edge":"left","width":40,"height":24,"open":false}]'>
  <div style="display: grid; place-items: center; width: 220px; height: 120px">凸起可以从任意一条边长出</div>
</tx-fusion-surface>`,
    },
  },
  'glass-surface': {
    tag: 'tx-glass-surface',
    markup: {
      en: `<tx-glass-surface width="360" height="160" border-radius="20" background-opacity="0.08">
  <div>
    <strong>Glass Journal</strong>
    <p>Layered clarity with visible depth</p>
  </div>
</tx-glass-surface>`,
      zh: `<tx-glass-surface width="360" height="160" border-radius="20" background-opacity="0.08">
  <div>
    <strong>玻璃手记</strong>
    <p>层次清晰，景深可见</p>
  </div>
</tx-glass-surface>`,
    },
  },
  'glow-text': {
    tag: 'tx-glow-text',
    markup: {
      en: `<tx-glow-text mode="text-clip" angle="18" band-size="30" duration-ms="1400" color="rgba(99, 102, 241, 0.9)">Sweep highlight over text</tx-glow-text>`,
      zh: `<tx-glow-text mode="text-clip" angle="18" band-size="30" duration-ms="1400" color="rgba(99, 102, 241, 0.9)">扫光掠过文字</tx-glow-text>`,
    },
  },
  'gradient-ascii': {
    tag: 'tx-gradient-ascii',
    markup: {
      en: `<tx-gradient-ascii preset="atmosphere" shape="horizon" style="display: block; height: 220px; border-radius: 14px">
  <div style="padding: 16px; color: #fff; font-weight: 600">Hover to scramble · Click for ripples</div>
</tx-gradient-ascii>`,
      zh: `<tx-gradient-ascii preset="atmosphere" shape="horizon" style="display: block; height: 220px; border-radius: 14px">
  <div style="padding: 16px; color: #fff; font-weight: 600">悬停扰动字符 · 点击释放波纹</div>
</tx-gradient-ascii>`,
    },
  },
  'gradient-border': {
    tag: 'tx-gradient-border',
    markup: {
      en: `<tx-gradient-border padding="16" border-radius="16">
  <div style="padding: 16px; border-radius: 12px; background: var(--tx-bg-color)">
    <strong>Pro plan</strong>
    <div>Shared workspaces and priority sync.</div>
  </div>
</tx-gradient-border>`,
      zh: `<tx-gradient-border padding="16" border-radius="16">
  <div style="padding: 16px; border-radius: 12px; background: var(--tx-bg-color)">
    <strong>Pro 套餐</strong>
    <div>共享工作区与优先同步。</div>
  </div>
</tx-gradient-border>`,
    },
  },
  'gradual-blur': {
    tag: 'tx-gradual-blur',
    markup: {
      en: `<section style="position: relative; height: 320px; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <div style="height: 100%; overflow-y: auto; padding: 2rem 1rem; line-height: 1.7">
    <div style="font-weight: 600; margin-bottom: 8px">Scrollable Content</div>
    <p>The blur builds up toward the bottom edge, so text fades out instead of being cut off.</p>
    <p>Five stacked layers on a bezier curve keep the ramp smooth.</p>
    <p>The overlay ignores the pointer, so the content underneath still scrolls and selects.</p>
    <p>Scroll down to watch the last lines come out from under the blur.</p>
    <div style="height: 120px"></div>
    <p>Bottom.</p>
  </div>
  <tx-gradual-blur target="parent" position="bottom" height="6rem" strength="2" div-count="5" curve="bezier" exponential opacity="1"></tx-gradual-blur>
</section>`,
      zh: `<section style="position: relative; height: 320px; overflow: hidden; border: 1px solid var(--tx-border-color); border-radius: 12px">
  <div style="height: 100%; overflow-y: auto; padding: 2rem 1rem; line-height: 1.7">
    <div style="font-weight: 600; margin-bottom: 8px">可滚动内容</div>
    <p>模糊向底部边缘逐层加深，文字是渐渐淡出，而不是被一刀切断。</p>
    <p>五层叠加配合贝塞尔曲线，让过渡保持平滑。</p>
    <p>遮罩不拦截指针，下面的内容照样可以滚动和选中。</p>
    <p>向下滚动，看最后几行从模糊下面露出来。</p>
    <div style="height: 120px"></div>
    <p>到底了。</p>
  </div>
  <tx-gradual-blur target="parent" position="bottom" height="6rem" strength="2" div-count="5" curve="bezier" exponential opacity="1"></tx-gradual-blur>
</section>`,
    },
  },
  'icon-morph': {
    tag: 'tx-icon-morph',
    markup: {
      en: `<tx-icon-morph icon="menu" size="48" spring="snappy" label="Menu"></tx-icon-morph>
<tx-icon-morph from="play" to="pause" progress="0.5" size="48" label="Play, halfway to pause"></tx-icon-morph>`,
      zh: `<tx-icon-morph icon="menu" size="48" spring="snappy" label="菜单"></tx-icon-morph>
<tx-icon-morph from="play" to="pause" progress="0.5" size="48" label="播放，正在过渡到暂停"></tx-icon-morph>`,
    },
  },
  'image-generation': {
    tag: 'tx-image-generation',
    markup: {
      en: `<tx-image-generation preset="pixels-organic">
  <div role="img" aria-label="Generating image" style="width: 220px; height: 220px; border-radius: 18px"></div>
</tx-image-generation>
<tx-image-generation preset="sweep-gradient" speed="0.8">
  <div role="img" aria-label="Generating image" style="width: 220px; height: 220px; border-radius: 18px"></div>
</tx-image-generation>`,
      zh: `<tx-image-generation preset="pixels-organic">
  <div role="img" aria-label="正在生成图像" style="width: 220px; height: 220px; border-radius: 18px"></div>
</tx-image-generation>
<tx-image-generation preset="sweep-gradient" speed="0.8">
  <div role="img" aria-label="正在生成图像" style="width: 220px; height: 220px; border-radius: 18px"></div>
</tx-image-generation>`,
    },
  },
  'keyframe-stroke-text': {
    tag: 'tx-keyframe-stroke-text',
    markup: {
      en: `<tx-keyframe-stroke-text text="Stroke + Fill" stroke-color="#0ea5e9" fill-color="#0f172a" duration-ms="2400" stroke-width="1.8" font-size="42" font-weight="600"></tx-keyframe-stroke-text>`,
      zh: `<tx-keyframe-stroke-text text="描边 + 填充" stroke-color="#0ea5e9" fill-color="#0f172a" duration-ms="2400" stroke-width="1.8" font-size="42" font-weight="600"></tx-keyframe-stroke-text>`,
    },
  },
  liquid: {
    tag: 'tx-liquid',
    markup: {
      en: `<tx-liquid fill="var(--tx-bg-color, #fff)" shadow="0 2px 8px rgba(0, 0, 0, 0.14)">
  <tx-liquid-item transition="bouncy">
    <span role="img" aria-label="Star" style="display: inline-grid; place-items: center; width: 48px; height: 48px">✦</span>
  </tx-liquid-item>
  <tx-liquid-item y="-14" transition="bouncy" delay="40">
    <span role="img" aria-label="Moon" style="display: inline-grid; place-items: center; width: 48px; height: 48px">☾</span>
  </tx-liquid-item>
  <tx-liquid-item transition="bouncy" delay="80">
    <span role="img" aria-label="Note" style="display: inline-grid; place-items: center; width: 48px; height: 48px">♪</span>
  </tx-liquid-item>
  <tx-liquid-item x="18" scale="1.1">
    <span role="img" aria-label="Add" style="display: inline-grid; place-items: center; width: 48px; height: 48px">＋</span>
  </tx-liquid-item>
</tx-liquid>`,
      zh: `<tx-liquid fill="var(--tx-bg-color, #fff)" shadow="0 2px 8px rgba(0, 0, 0, 0.14)">
  <tx-liquid-item transition="bouncy">
    <span role="img" aria-label="星标" style="display: inline-grid; place-items: center; width: 48px; height: 48px">✦</span>
  </tx-liquid-item>
  <tx-liquid-item y="-14" transition="bouncy" delay="40">
    <span role="img" aria-label="夜间" style="display: inline-grid; place-items: center; width: 48px; height: 48px">☾</span>
  </tx-liquid-item>
  <tx-liquid-item transition="bouncy" delay="80">
    <span role="img" aria-label="音乐" style="display: inline-grid; place-items: center; width: 48px; height: 48px">♪</span>
  </tx-liquid-item>
  <tx-liquid-item x="18" scale="1.1">
    <span role="img" aria-label="添加" style="display: inline-grid; place-items: center; width: 48px; height: 48px">＋</span>
  </tx-liquid-item>
</tx-liquid>`,
    },
  },
  'markdown-editor': {
    tag: 'tx-markdown-editor',
    markup: {
      en: `<tx-markdown-editor min-height="320" max-height="560" placeholder="Write something, or type : for emoji…" labels='{"wysiwyg":"Rich text","source":"Markdown","preview":"Preview","words":"{count} words","characters":"{count} characters"}' value="# Tuff 2.5 release notes :tada:

This release rewrites the CoreBox search pipeline: ==cold start is 38% faster==.

## What's new

- [x] Incremental writes for the file index :rocket:
- [x] Images and rich text on the clipboard
- [ ] HiDPI tray icon on Windows

> [!TIP]
> Press ⌥Space to open CoreBox from anywhere.

| Metric | 2.4 | 2.5 |
| --- | --- | --- |
| Cold start | 820 ms | 510 ms |
| Index 100k files | 46 s | 19 s |
"></tx-markdown-editor>`,
      zh: `<tx-markdown-editor min-height="320" max-height="560" placeholder="写点什么，或者输入 : 插入表情…" labels='{"wysiwyg":"所见即所得","source":"Markdown","preview":"预览","words":"{count} 字","characters":"{count} 字符"}' value="# Tuff 2.5 发布说明 :tada:

这一版重写了 CoreBox 的搜索管线：==冷启动快了 38%==。

## 更新内容

- [x] 文件索引改为增量写入 :rocket:
- [x] 剪贴板支持图片与富文本
- [ ] Windows 托盘图标适配高分屏

> [!TIP]
> 按 ⌥Space 随时唤起 CoreBox。

| 指标 | 2.4 | 2.5 |
| --- | --- | --- |
| 冷启动 | 820 ms | 510 ms |
| 索引 10 万个文件 | 46 s | 19 s |
"></tx-markdown-editor>`,
    },
  },
  'metal-fx': {
    tag: 'tx-metal-fx',
    markup: {
      en: `<tx-metal-fx preset="chromatic">
  <a href="#pricing" style="display: inline-flex; align-items: center; height: 36px; padding: 0 18px">Upgrade to Pro</a>
</tx-metal-fx>
<tx-metal-fx variant="circle" preset="chromatic" inner-shadow strength="0.9">
  <button type="button" aria-label="Send" style="width: 40px; height: 40px; border: 0; border-radius: 999px">↑</button>
</tx-metal-fx>
<span>Plan <tx-metal-text font="500 28px/1.2 Inter, system-ui, sans-serif" color="#e2e2e2" children="Pro"></tx-metal-text></span>
<span>Live mode <tx-metal-badge children="New"></tx-metal-badge></span>`,
      zh: `<tx-metal-fx preset="chromatic">
  <a href="#pricing" style="display: inline-flex; align-items: center; height: 36px; padding: 0 18px">升级到 Pro</a>
</tx-metal-fx>
<tx-metal-fx variant="circle" preset="chromatic" inner-shadow strength="0.9">
  <button type="button" aria-label="发送" style="width: 40px; height: 40px; border: 0; border-radius: 999px">↑</button>
</tx-metal-fx>
<span>方案 <tx-metal-text font="500 28px/1.2 Inter, system-ui, sans-serif" color="#e2e2e2" children="Pro"></tx-metal-text></span>
<span>实时模式 <tx-metal-badge children="新"></tx-metal-badge></span>`,
    },
  },
  'metric-card': {
    tag: 'tx-metric-card',
    markup: {
      en: `<tx-metric-card
  title="Solar"
  value="1.9"
  unit="kW"
  meta="Peak 3.1 kW at 13:05"
  scope="Today · kW"
  icon="i-carbon-solar-panel"
  tone="amber"
  delta='{"value":"0.5 kW","direction":"up","tone":"positive"}'
  chart='{
    "type":"area","domain":[0,3.3],"nowIndex":7,
    "series":[{"value":0.02,"label":"06"},{"value":0.55,"label":"08"},{"value":1.45,"label":"10"},{"value":2.42,"label":"11"},{"value":3.1,"label":"13:05","displayValue":"3.1"},{"value":2.95,"label":"14"},{"value":2.48,"label":"16"},{"value":1.9,"label":"18"},{"value":0.92,"label":"19:30"},{"value":0.05,"label":"21"}],
    "callouts":[{"index":4,"label":"3.1","placement":"top","marker":"ring"}],
    "yTicks":[{"value":3,"label":"3"},{"value":1.5,"label":""},{"value":0,"label":"0"}],
    "xTicks":[{"value":0,"label":"06"},{"value":4,"label":"12"},{"value":7,"label":"18"},{"value":9,"label":"21"}]
  }'
></tx-metric-card>`,
      zh: `<tx-metric-card
  title="光伏发电"
  value="1.9"
  unit="kW"
  meta="峰值 3.1 kW (13:05)"
  scope="今日 · kW"
  icon="i-carbon-solar-panel"
  tone="amber"
  delta='{"value":"0.5 kW","direction":"up","tone":"positive"}'
  chart='{
    "type":"area","domain":[0,3.3],"nowIndex":7,
    "series":[{"value":0.02,"label":"06"},{"value":0.55,"label":"08"},{"value":1.45,"label":"10"},{"value":2.42,"label":"11"},{"value":3.1,"label":"13:05","displayValue":"3.1"},{"value":2.95,"label":"14"},{"value":2.48,"label":"16"},{"value":1.9,"label":"18"},{"value":0.92,"label":"19:30"},{"value":0.05,"label":"21"}],
    "callouts":[{"index":4,"label":"3.1","placement":"top","marker":"ring"}],
    "yTicks":[{"value":3,"label":"3"},{"value":1.5,"label":""},{"value":0,"label":"0"}],
    "xTicks":[{"value":0,"label":"06"},{"value":4,"label":"12"},{"value":7,"label":"18"},{"value":9,"label":"21"}]
  }'
></tx-metric-card>`,
    },
  },
  'micro-slats': {
    tag: 'tx-micro-slats',
    markup: {
      en: `<tx-micro-slats preset="swell" color="#a855f7" style="display: block; height: 220px; border-radius: 14px"></tx-micro-slats>`,
      zh: `<tx-micro-slats preset="swell" color="#a855f7" style="display: block; height: 220px; border-radius: 14px"></tx-micro-slats>`,
    },
  },
  morph: {
    tag: 'tx-morph',
    markup: {
      en: `<tx-morph morph-key="idle" radius="12" fill="var(--tx-color-primary)">
  <button type="button" style="height: 38px; padding: 0 18px; border: 0; background: none; color: #fff; font: inherit; font-weight: 500">Connect earbuds</button>
</tx-morph>`,
      zh: `<tx-morph morph-key="idle" radius="12" fill="var(--tx-color-primary)">
  <button type="button" style="height: 38px; padding: 0 18px; border: 0; background: none; color: #fff; font: inherit; font-weight: 500">连接耳机</button>
</tx-morph>`,
    },
  },
  motion: {
    tag: 'tx-motion',
    markup: {
      en: `<div class="tuff-fw-stage__row">
  <tx-motion variant="fade-up"><span>fade-up</span></tx-motion>
  <tx-motion variant="slide-left" delay="45"><span>slide-left</span></tx-motion>
  <tx-motion variant="scale-in" delay="90"><span>scale-in</span></tx-motion>
  <tx-motion variant="glow-button">Publish now</tx-motion>
</div>
<tx-motion variant="card-hover" items='[
  {"id":0,"title":"Draft","description":"Gather what you plan to post."},
  {"id":1,"title":"Review","description":"Check the copy and images."},
  {"id":2,"title":"Publish","description":"Publish once it all looks right."}
]'></tx-motion>`,
      zh: `<div class="tuff-fw-stage__row">
  <tx-motion variant="fade-up"><span>fade-up</span></tx-motion>
  <tx-motion variant="slide-left" delay="45"><span>slide-left</span></tx-motion>
  <tx-motion variant="scale-in" delay="90"><span>scale-in</span></tx-motion>
  <tx-motion variant="glow-button">立即发布</tx-motion>
</div>
<tx-motion variant="card-hover" items='[
  {"id":0,"title":"草稿","description":"先把要发的内容整理好。"},
  {"id":1,"title":"复核","description":"检查文字和配图。"},
  {"id":2,"title":"发布","description":"确认无误后提交发布。"}
]'></tx-motion>`,
    },
  },
  'motion-button': {
    tag: 'tx-motion-button',
    markup: {
      en: `<tx-motion-button source-id="2" label="Star on GitHub"></tx-motion-button>
<tx-motion-button source-id="4" label="Copy hash" active-label="Copied" selected></tx-motion-button>
<tx-motion-button variant="morph" icon="menu" active-icon="close" label="Open menu" active-label="Close menu"></tx-motion-button>
<tx-motion-button source-id="20" label="Like" count="12" burst></tx-motion-button>
<tx-motion-button variant="focus-blur" aria-label="Project links" items='[{"label":"Docs","href":"#docs"},{"label":"Changelog","href":"#changelog"},{"label":"Community","href":"#community"}]'></tx-motion-button>`,
      zh: `<tx-motion-button source-id="2" label="为 GitHub 项目加星"></tx-motion-button>
<tx-motion-button source-id="4" label="复制提交哈希" active-label="已复制" selected></tx-motion-button>
<tx-motion-button variant="morph" icon="menu" active-icon="close" label="展开菜单" active-label="收起菜单"></tx-motion-button>
<tx-motion-button source-id="20" label="点赞" count="12" burst></tx-motion-button>
<tx-motion-button variant="focus-blur" aria-label="项目链接" items='[{"label":"文档","href":"#docs"},{"label":"更新日志","href":"#changelog"},{"label":"社区","href":"#community"}]'></tx-motion-button>`,
    },
  },
  'motion-control': {
    tag: 'tx-motion-control',
    markup: {
      en: `<tx-motion-control variant="frequency-selector" value="weekly" labels='{"frequency":"Frequency","confirm":"Confirm selection"}' options='[{"value":"daily","label":"Daily"},{"value":"weekly","label":"Weekly"},{"value":"monthly","label":"Monthly"},{"value":"yearly","label":"Yearly"}]'></tx-motion-control>
<tx-motion-control variant="yui-category-select" value="design" labels='{"choose":"Choose an option"}' options='[{"value":"design","label":"Design"},{"value":"dev","label":"Development"},{"value":"test","label":"Testing"}]'></tx-motion-control>
<tx-motion-control variant="quantity-counter" value="3" min="1" max="20" labels='{"increase":"Increase","decrease":"Decrease"}'></tx-motion-control>`,
      zh: `<tx-motion-control variant="frequency-selector" value="weekly" labels='{"frequency":"频率","confirm":"确认选择"}' options='[{"value":"daily","label":"每天"},{"value":"weekly","label":"每周"},{"value":"monthly","label":"每月"},{"value":"yearly","label":"每年"}]'></tx-motion-control>
<tx-motion-control variant="yui-category-select" value="design" labels='{"choose":"选择选项"}' options='[{"value":"design","label":"设计"},{"value":"dev","label":"开发"},{"value":"test","label":"测试"}]'></tx-motion-control>
<tx-motion-control variant="quantity-counter" value="3" min="1" max="20" labels='{"increase":"增加","decrease":"减少"}'></tx-motion-control>`,
    },
  },
  'motion-dock': {
    tag: 'tx-motion-dock',
    markup: {
      en: `<tx-motion-dock active-id="files" reorderable
  labels='{"dock":"Application dock","reordered":"Moved {label} to position {position} of {total}."}'
  items='[{"id":"files","label":"Files"},{"id":"search","label":"Search"},{"id":"calendar","label":"Calendar"},{"id":"terminal","label":"Terminal"},{"id":"settings","label":"Settings"},{"id":"locked","label":"Locked","disabled":true}]'></tx-motion-dock>`,
      zh: `<tx-motion-dock active-id="files" reorderable
  labels='{"dock":"应用程序栏","reordered":"已将{label}移到第 {position} 项，共 {total} 项。"}'
  items='[{"id":"files","label":"文件"},{"id":"search","label":"搜索"},{"id":"calendar","label":"日历"},{"id":"terminal","label":"终端"},{"id":"settings","label":"设置"},{"id":"locked","label":"锁定","disabled":true}]'></tx-motion-dock>`,
    },
  },
  'motion-form': {
    tag: 'tx-motion-form',
    markup: {
      en: `<div class="tuff-fw-stage__stack">
  <tx-motion-form variant="floating-label-input" label="Floating label" placeholder="Enter a value…"></tx-motion-form>
  <tx-motion-form variant="password-toggle" label="Password reveal" value="correct-horse-battery" labels='{"showPassword":"Show password","hidePassword":"Hide password","capsLock":"CapsLock is on"}'></tx-motion-form>
  <tx-motion-form variant="radio-scale" label="Radio spring scale" value="vue" options='[{"value":"vue","label":"Vue"},{"value":"react","label":"React"},{"value":"svelte","label":"Svelte"}]'></tx-motion-form>
  <tx-motion-form variant="checkbox-draw" label="Checkbox path draw"></tx-motion-form>
</div>`,
      zh: `<div class="tuff-fw-stage__stack">
  <tx-motion-form variant="floating-label-input" label="浮动标签" placeholder="输入内容…"></tx-motion-form>
  <tx-motion-form variant="password-toggle" label="密码显示切换" value="correct-horse-battery" labels='{"showPassword":"显示密码","hidePassword":"隐藏密码","capsLock":"大写锁定已开启"}'></tx-motion-form>
  <tx-motion-form variant="radio-scale" label="单选弹簧缩放" value="vue" options='[{"value":"vue","label":"Vue"},{"value":"react","label":"React"},{"value":"svelte","label":"Svelte"}]'></tx-motion-form>
  <tx-motion-form variant="checkbox-draw" label="复选路径绘制"></tx-motion-form>
</div>`,
    },
  },
  'motion-loader': {
    tag: 'tx-motion-loader',
    markup: {
      en: `<tx-motion-loader variant="ios-spinner" label="Loading"></tx-motion-loader>
<tx-motion-loader variant="apple-pulse-dots" label="Thinking"></tx-motion-loader>
<tx-motion-loader variant="apple-sound-wave" label="Wait"></tx-motion-loader>`,
      zh: `<tx-motion-loader variant="ios-spinner" label="加载中"></tx-motion-loader>
<tx-motion-loader variant="apple-pulse-dots" label="思考中"></tx-motion-loader>
<tx-motion-loader variant="apple-sound-wave" label="请稍候"></tx-motion-loader>`,
    },
  },
  'motion-metric': {
    tag: 'tx-motion-metric',
    markup: {
      en: `<tx-motion-metric
  variant="m-sales-arc"
  labels='{"period":"Period","empty":"No data for this period"}'
  data='{"title":"Sales target","description":"Listings delivered against plan","target":100,"unit":"%"}'
  periods='[
    {"value":"monthly","label":"This month","data":{"value":70,"metrics":[{"id":"listed","label":"Listed","value":30,"unit":"%"},{"id":"delivered","label":"Delivered","value":40,"unit":"%"}]}},
    {"value":"yearly","label":"This year","data":{"value":85,"metrics":[{"id":"listed","label":"Listed","value":35,"unit":"%"},{"id":"delivered","label":"Delivered","value":50,"unit":"%"}]}}
  ]'
></tx-motion-metric>`,
      zh: `<tx-motion-metric
  variant="m-sales-arc"
  labels='{"period":"周期","empty":"当前周期没有数据"}'
  data='{"title":"销售目标","description":"挂牌与交付相对计划的完成度","target":100,"unit":"%"}'
  periods='[
    {"value":"monthly","label":"本月","data":{"value":70,"metrics":[{"id":"listed","label":"已挂牌","value":30,"unit":"%"},{"id":"delivered","label":"已交付","value":40,"unit":"%"}]}},
    {"value":"yearly","label":"本年","data":{"value":85,"metrics":[{"id":"listed","label":"已挂牌","value":35,"unit":"%"},{"id":"delivered","label":"已交付","value":50,"unit":"%"}]}}
  ]'
></tx-motion-metric>`,
    },
  },
  'motion-text': {
    tag: 'tx-motion-text',
    markup: {
      en: `<tx-motion-text variant="txt-blurup-word" locale="en" text="Design motion, keep the original text"></tx-motion-text>`,
      zh: `<tx-motion-text variant="txt-blurup-word" locale="zh" text="设计动效，保留原文"></tx-motion-text>`,
    },
  },
  'motion-transition': {
    tag: 'tx-motion-transition',
    markup: {
      en: `<tx-motion-transition model-value="0" variant="spatial-door-portal">
  <div style="padding: 16px; border: 1px solid var(--tx-border-color-light); border-radius: 14px">
    <small>Content revision 0</small>
    <h4>Project overview</h4>
    <p>Organize requirements, owners and pending decisions.</p>
  </div>
</tx-motion-transition>`,
      zh: `<tx-motion-transition model-value="0" variant="spatial-door-portal">
  <div style="padding: 16px; border: 1px solid var(--tx-border-color-light); border-radius: 14px">
    <small>内容版本 0</small>
    <h4>项目概览</h4>
    <p>整理需求、负责人和待确认事项。</p>
  </div>
</tx-motion-transition>`,
    },
  },
  'neon-text': {
    tag: 'tx-neon-text',
    markup: {
      en: `<div style="display: grid; place-items: center; min-height: 180px; padding: 32px 24px; border-radius: 16px; background: radial-gradient(120% 90% at 50% 40%, #1b1d27, #0b0c11)">
  <tx-neon-text text="Open Late" color="#ff3d8b" theme="dark" style="font-size: clamp(36px, 7vw, 60px); font-weight: 600; letter-spacing: 0.04em"></tx-neon-text>
</div>`,
      zh: `<div style="display: grid; place-items: center; min-height: 180px; padding: 32px 24px; border-radius: 16px; background: radial-gradient(120% 90% at 50% 40%, #1b1d27, #0b0c11)">
  <tx-neon-text text="通宵营业" color="#ff3d8b" theme="dark" style="font-size: clamp(36px, 7vw, 60px); font-weight: 600; letter-spacing: 0.04em"></tx-neon-text>
</div>`,
    },
  },
  'outline-border': {
    tag: 'tx-outline-border',
    markup: {
      en: `<tx-outline-border ring-width="2" ring-color="var(--tx-color-primary)" offset="2" offset-bg="var(--tx-bg-color)">
  <div style="display: grid; width: 44px; height: 44px; place-items: center; border-radius: 999px; background: linear-gradient(135deg, #409eff, #7c3aed); color: #fff; font-size: 13px; font-weight: 700">TX</div>
</tx-outline-border>
<tx-outline-border variant="border" border-width="2" border-color="var(--tx-border-color)" padding="2" shape="rect" border-radius="12">
  <div style="display: grid; width: 44px; height: 44px; place-items: center; border-radius: 10px; background: linear-gradient(135deg, #0f172a, #475569); color: #fff; font-size: 13px; font-weight: 700">UI</div>
</tx-outline-border>`,
      zh: `<tx-outline-border ring-width="2" ring-color="var(--tx-color-primary)" offset="2" offset-bg="var(--tx-bg-color)">
  <div style="display: grid; width: 44px; height: 44px; place-items: center; border-radius: 999px; background: linear-gradient(135deg, #409eff, #7c3aed); color: #fff; font-size: 13px; font-weight: 700">TX</div>
</tx-outline-border>
<tx-outline-border variant="border" border-width="2" border-color="var(--tx-border-color)" padding="2" shape="rect" border-radius="12">
  <div style="display: grid; width: 44px; height: 44px; place-items: center; border-radius: 10px; background: linear-gradient(135deg, #0f172a, #475569); color: #fff; font-size: 13px; font-weight: 700">UI</div>
</tx-outline-border>`,
    },
  },
  'paper-crumple': {
    tag: 'tx-paper-crumple',
    markup: {
      en: `<tx-paper-crumple release-mode="creased" width="260" height="190" style="display: block; height: 260px"></tx-paper-crumple>`,
      zh: `<tx-paper-crumple release-mode="creased" width="260" height="190" style="display: block; height: 260px"></tx-paper-crumple>`,
    },
  },
  'physics-motion': {
    tag: 'tx-physics-motion',
    markup: {
      en: `<tx-physics-motion variant="anim-card-peel" trigger="auto" aria-label="Card stack peel" labels='{"replay":"Replay animation","content":"TuffEx","north":"N","south":"S"}'></tx-physics-motion>`,
      zh: `<tx-physics-motion variant="anim-card-peel" trigger="auto" aria-label="卡片堆叠揭开" labels='{"replay":"重放动画","content":"TuffEx","north":"北","south":"南"}'></tx-physics-motion>`,
    },
  },
  'pixel-field': {
    tag: 'tx-pixel-field',
    markup: {
      en: `<tx-pixel-field preset="orb" palette="violet" stage="obsidian" interaction="repel" pixel-size="3" gap="1.6" radius="20" aspect-ratio="4 / 3"
  aria-label="Violet orb particle field" style="display: block; width: 320px">
  <div>
    <strong>Orb</strong>
    <p>Move the pointer across the field to push the particles away.</p>
  </div>
</tx-pixel-field>`,
      zh: `<tx-pixel-field preset="orb" palette="violet" stage="obsidian" interaction="repel" pixel-size="3" gap="1.6" radius="20" aspect-ratio="4 / 3"
  aria-label="紫色球体粒子场" style="display: block; width: 320px">
  <div>
    <strong>球体</strong>
    <p>在粒子场上移动指针，粒子会被推开。</p>
  </div>
</tx-pixel-field>`,
    },
  },
  'prism-glow': {
    tag: 'tx-prism-glow',
    markup: {
      en: `<tx-prism-glow style="display: grid; max-width: 480px; min-height: 200px; overflow: hidden; border-radius: 16px; background: var(--tx-bg-color-overlay, #fff); box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5)">
  <div style="display: flex; flex-direction: column; gap: 4px; padding: 18px 20px">
    <strong style="font-size: 14px">Generating canvas</strong>
    <span style="font-size: 13px; color: var(--tx-text-color-regular, #606266)">Building 3 layers from your prompt</span>
  </div>
</tx-prism-glow>`,
      zh: `<tx-prism-glow style="display: grid; max-width: 480px; min-height: 200px; overflow: hidden; border-radius: 16px; background: var(--tx-bg-color-overlay, #fff); box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5)">
  <div style="display: flex; flex-direction: column; gap: 4px; padding: 18px 20px">
    <strong style="font-size: 14px">正在生成画布</strong>
    <span style="font-size: 13px; color: var(--tx-text-color-regular, #606266)">根据提示词生成 3 个图层</span>
  </div>
</tx-prism-glow>`,
    },
  },
  'resize-box': {
    tag: 'tx-resize-box',
    markup: {
      en: `<tx-resize-box as="section" width="220" height="132" duration="360" easing="cubic-bezier(0.22, 1, 0.36, 1)" style="display: inline-block; overflow: hidden; border: 1px solid var(--tx-border-color-light); border-radius: 14px">
  <div style="padding: 14px">
    <small>RC.04</small>
    <strong style="display: block; margin: 4px 0 8px">Deployment overview</strong>
    <div>Release candidate <b>1.0.0-beta.4</b></div>
    <div>Checks <b>Ready</b></div>
    <div style="margin-top: 12px">Overflow content beyond the compact target · Queued</div>
  </div>
</tx-resize-box>`,
      zh: `<tx-resize-box as="section" width="220" height="132" duration="360" easing="cubic-bezier(0.22, 1, 0.36, 1)" style="display: inline-block; overflow: hidden; border: 1px solid var(--tx-border-color-light); border-radius: 14px">
  <div style="padding: 14px">
    <small>RC.04</small>
    <strong style="display: block; margin: 4px 0 8px">部署概览</strong>
    <div>候选版本 <b>1.0.0-beta.4</b></div>
    <div>检查项 <b>已就绪</b></div>
    <div style="margin-top: 12px">紧凑尺寸下的溢出内容 · 等待发布</div>
  </div>
</tx-resize-box>`,
    },
  },
  'search-panel': {
    tag: 'tx-search-panel',
    markup: {
      en: `<tx-search-panel placeholder="Search flavors…" empty-title="No results found" empty-description="Adjust your search to try again" items='[
  {"id":"a","label":"Forecast summer demand"},
  {"id":"b","label":"Find waffle cone suppliers","keywords":["vendor"]},
  {"id":"c","label":"Compare seasonal flavors"},
  {"id":"d","label":"Draft flavor launch plan"},
  {"id":"e","label":"Check cold-chain status"},
  {"id":"f","label":"Audit sugar costs"},
  {"id":"g","label":"Retire low sellers","disabled":true}
]'></tx-search-panel>`,
      zh: `<tx-search-panel placeholder="搜索口味…" empty-title="没有匹配结果" empty-description="换个关键词再试一次" items='[
  {"id":"a","label":"预测夏季需求","keywords":["forecast"]},
  {"id":"b","label":"寻找蛋筒供应商","keywords":["vendor","供应"]},
  {"id":"c","label":"对比季节性口味"},
  {"id":"d","label":"起草新品上市计划"},
  {"id":"e","label":"检查冷链状态"},
  {"id":"f","label":"审计糖类成本"},
  {"id":"g","label":"下架滞销口味","disabled":true}
]'></tx-search-panel>`,
    },
  },
  'signal-meter': {
    tag: 'tx-signal-meter',
    markup: {
      en: `<div><tx-signal-meter value="3" tone="var(--tx-bui-green)" label="High confidence"></tx-signal-meter> High confidence</div>
<div><tx-signal-meter value="2" tone="var(--tx-bui-orange)" label="Needs review"></tx-signal-meter> Needs review</div>
<div><tx-signal-meter value="1" tone="var(--tx-bui-red)" label="Weak evidence"></tx-signal-meter> Weak evidence</div>
<div><tx-signal-meter value="0" tone="var(--tx-bui-ink-3)" label="No signal"></tx-signal-meter> No signal</div>`,
      zh: `<div><tx-signal-meter value="3" tone="var(--tx-bui-green)" label="高置信"></tx-signal-meter> 高置信</div>
<div><tx-signal-meter value="2" tone="var(--tx-bui-orange)" label="需要复核"></tx-signal-meter> 需要复核</div>
<div><tx-signal-meter value="1" tone="var(--tx-bui-red)" label="证据薄弱"></tx-signal-meter> 证据薄弱</div>
<div><tx-signal-meter value="0" tone="var(--tx-bui-ink-3)" label="无信号"></tx-signal-meter> 无信号</div>`,
    },
  },
  'spark-chart': {
    tag: 'tx-spark-chart',
    markup: {
      en: `<tx-spark-chart
  grid
  x-axis
  y-axis
  aria-label="Trend snapshot"
  style="display: block; max-width: 356px; height: 178px"
  series='[
    {"id":"mint","label":"Mint Chip","color":"var(--tx-bui-orange)","data":[{"time":1780315200,"value":-2.9},{"time":1780315800,"value":-3.18},{"time":1780316400,"value":-3.23},{"time":1780317000,"value":-3.12},{"time":1780317600,"value":-3.86},{"time":1780318200,"value":-3.52},{"time":1780318800,"value":-3.93},{"time":1780319400,"value":-3.96},{"time":1780320000,"value":-3.95},{"time":1780320600,"value":-4.41},{"time":1780321200,"value":-4.12},{"time":1780321800,"value":-4.04}]},
    {"id":"pistachio","label":"Pistachio","color":"var(--tx-bui-accent)","data":[{"time":1780315200,"value":0.22},{"time":1780315800,"value":0.45},{"time":1780316400,"value":0.51},{"time":1780317000,"value":0.55},{"time":1780317600,"value":0.91},{"time":1780318200,"value":0.76},{"time":1780318800,"value":1.02},{"time":1780319400,"value":1.01},{"time":1780320000,"value":1.05},{"time":1780320600,"value":1.15},{"time":1780321200,"value":1.16},{"time":1780321800,"value":1.35}]}
  ]'
></tx-spark-chart>`,
      zh: `<tx-spark-chart
  grid
  x-axis
  y-axis
  aria-label="趋势快照"
  style="display: block; max-width: 356px; height: 178px"
  series='[
    {"id":"mint","label":"薄荷脆片","color":"var(--tx-bui-orange)","data":[{"time":1780315200,"value":-2.9},{"time":1780315800,"value":-3.18},{"time":1780316400,"value":-3.23},{"time":1780317000,"value":-3.12},{"time":1780317600,"value":-3.86},{"time":1780318200,"value":-3.52},{"time":1780318800,"value":-3.93},{"time":1780319400,"value":-3.96},{"time":1780320000,"value":-3.95},{"time":1780320600,"value":-4.41},{"time":1780321200,"value":-4.12},{"time":1780321800,"value":-4.04}]},
    {"id":"pistachio","label":"开心果","color":"var(--tx-bui-accent)","data":[{"time":1780315200,"value":0.22},{"time":1780315800,"value":0.45},{"time":1780316400,"value":0.51},{"time":1780317000,"value":0.55},{"time":1780317600,"value":0.91},{"time":1780318200,"value":0.76},{"time":1780318800,"value":1.02},{"time":1780319400,"value":1.01},{"time":1780320000,"value":1.05},{"time":1780320600,"value":1.15},{"time":1780321200,"value":1.16},{"time":1780321800,"value":1.35}]}
  ]'
></tx-spark-chart>`,
    },
  },
  stagger: {
    tag: 'tx-stagger',
    markup: {
      en: `<tx-stagger tag="div" delay-step="30" duration="180">
  <div>First</div>
  <div>Second</div>
  <div>Third</div>
</tx-stagger>`,
      zh: `<tx-stagger tag="div" delay-step="30" duration="180">
  <div>第一项</div>
  <div>第二项</div>
  <div>第三项</div>
</tx-stagger>`,
    },
  },
  terminal: {
    tag: 'tx-terminal',
    markup: {
      en: `<tx-terminal read-only labels='{"ariaLabel":"Read-only log demo"}' lines='["\\u001b[32m[info]\\u001b[0m TuffEx · 中文日志 ✓","\\u001b[36m[001]\\u001b[0m Appended record","\\u001b[36m[002]\\u001b[0m Appended record","\\u001b[34m[history]\\u001b[0m Historical records"]' style="display: block; height: 224px"></tx-terminal>`,
      zh: `<tx-terminal read-only labels='{"ariaLabel":"只读日志演示"}' lines='["\\u001b[32m[info]\\u001b[0m TuffEx · 中文日志 ✓","\\u001b[36m[001]\\u001b[0m 追加记录","\\u001b[36m[002]\\u001b[0m 追加记录","\\u001b[34m[history]\\u001b[0m 历史记录"]' style="display: block; height: 224px"></tx-terminal>`,
    },
  },
  'text-morph': {
    tag: 'tx-text-morph',
    markup: {
      en: `<tx-text-morph text="Hello world" duration-ms="400"></tx-text-morph>
<tx-text-morph text="$1,318" numbers></tx-text-morph>`,
      zh: `<tx-text-morph text="你好，世界" duration-ms="400"></tx-text-morph>
<tx-text-morph text="$1,318" numbers></tx-text-morph>`,
    },
  },
  'text-transformer': {
    tag: 'tx-text-transformer',
    markup: {
      en: `<tx-text-transformer text="Hello world"></tx-text-transformer>
<tx-text-transformer text="Operational" mode="fade" duration-ms="260" blur-px="10"></tx-text-transformer>`,
      zh: `<tx-text-transformer text="你好，世界"></tx-text-transformer>
<tx-text-transformer text="运行正常" mode="fade" duration-ms="260" blur-px="10"></tx-text-transformer>`,
    },
  },
  'touch-surface': {
    tag: 'tx-touch-surface',
    markup: {
      en: `<tx-touch-surface lean="0.1" hover-lift="0.3" press-grow="0.06" stretch="0.0001">
  <span style="display: grid; place-items: center; width: 176px; height: 64px">Base</span>
</tx-touch-surface>
<tx-touch-surface surface="glass" lean="0.1" hover-lift="0.3" press-grow="0.06" stretch="0.0001">
  <span>Glass</span>
</tx-touch-surface>`,
      zh: `<tx-touch-surface lean="0.1" hover-lift="0.3" press-grow="0.06" stretch="0.0001">
  <span style="display: grid; place-items: center; width: 176px; height: 64px">基础面</span>
</tx-touch-surface>
<tx-touch-surface surface="glass" lean="0.1" hover-lift="0.3" press-grow="0.06" stretch="0.0001">
  <span>玻璃面</span>
</tx-touch-surface>`,
    },
  },
  transition: {
    tag: 'tx-transition',
    markup: {
      en: `<tx-transition preset="slide-fade" duration="220" mode="out-in">
  <div style="padding: 10px 12px">
    <div style="font-weight: 600; margin-bottom: 8px">Panel A</div>
    <div style="height: 90px; border-radius: 12px; background: color-mix(in srgb, var(--tx-color-primary, #409eff) 12%, transparent)"></div>
  </div>
</tx-transition>
<div class="tuff-fw-stage__row">
  <tx-transition-fade><span>Fade A</span></tx-transition-fade>
  <tx-transition-slide-fade><span>SlideFade A</span></tx-transition-slide-fade>
  <tx-transition-rebound><span>Rebound A</span></tx-transition-rebound>
</div>`,
      zh: `<tx-transition preset="slide-fade" duration="220" mode="out-in">
  <div style="padding: 10px 12px">
    <div style="font-weight: 600; margin-bottom: 8px">面板 A</div>
    <div style="height: 90px; border-radius: 12px; background: color-mix(in srgb, var(--tx-color-primary, #409eff) 12%, transparent)"></div>
  </div>
</tx-transition>
<div class="tuff-fw-stage__row">
  <tx-transition-fade><span>淡入淡出 A</span></tx-transition-fade>
  <tx-transition-slide-fade><span>滑动淡入 A</span></tx-transition-slide-fade>
  <tx-transition-rebound><span>回弹 A</span></tx-transition-rebound>
</div>`,
    },
  },
  'tuff-logo-stroke': {
    tag: 'tx-tuff-logo-stroke',
    markup: {
      en: `<tx-tuff-logo-stroke size="128" mode="breathe" duration-ms="2800" stroke-color="#3b82f6" fill-start-color="#0ea5e9" fill-end-color="#8b5cf6" outer-start-color="#fb7185" outer-end-color="#7e22ce"></tx-tuff-logo-stroke>`,
      zh: `<tx-tuff-logo-stroke size="128" mode="breathe" duration-ms="2800" stroke-color="#3b82f6" fill-start-color="#0ea5e9" fill-end-color="#8b5cf6" outer-start-color="#fb7185" outer-end-color="#7e22ce"></tx-tuff-logo-stroke>`,
    },
  },
  'version-capsule': {
    tag: 'tx-version-capsule',
    markup: {
      en: `<tx-version-capsule version="v2.4.13-beta.19" channel="BETA" tone="preview" history-label="History" download-label="Download this build">
  <tx-version-download-panel slot="download"
    builds-label="Choose a build"
    download-label="Download"
    notice='{"tone":"warning","title":"Preview channel build","description":"Heads up: this build is not fully signed or regression-tested yet.","points":["Features may change without notice","Not fully regression-tested","Recommended for early adopters only"]}'
    builds='[
      {"id":"mac-arm","name":"macOS · Apple silicon","meta":".dmg · 126 MB","href":"#mac-arm","recommended":true,"icon":"i-carbon-apple"},
      {"id":"mac-x64","name":"macOS · Intel","meta":".dmg · 131 MB","href":"#mac-x64","icon":"i-carbon-apple"},
      {"id":"win","name":"Windows · x64","meta":".exe · 118 MB","href":"#win","icon":"i-carbon-grid"},
      {"id":"linux","name":"Linux · x64","meta":".AppImage · 140 MB","href":"#linux","icon":"i-carbon-linux-alt"}
    ]'
  ></tx-version-download-panel>
  <tx-version-history-panel slot="history"
    title="Version history"
    count-label="6 releases"
    notes-label="What's new"
    latest='{"id":"1","tag":"v2.4.13-beta.19","channel":"BETA","tone":"preview","date":"Jul 21","note":"Hardened app icon self-healing and fixed several build issues."}'
    entries='[
      {"id":"2","tag":"v2.4.13-beta.18","channel":"BETA","tone":"preview","date":"Jul 21","href":"#b18"},
      {"id":"3","tag":"v2.4.12","channel":"RELEASE","tone":"stable","date":"Jul 12","href":"#v2412"},
      {"id":"4","tag":"v2.4.11","channel":"RELEASE","tone":"stable","date":"Jul 3","href":"#v2411"}
    ]'
  ></tx-version-history-panel>
</tx-version-capsule>`,
      zh: `<tx-version-capsule version="v2.4.13-beta.19" channel="BETA" tone="preview" history-label="历史版本" download-label="下载此构建">
  <tx-version-download-panel slot="download"
    builds-label="选择构建"
    download-label="下载"
    notice='{"tone":"warning","title":"预发布通道构建","description":"安装前请知悉：该版本尚未通过完整签名与回归验证。","points":["功能可能随时调整","未经过完整回归测试","建议仅尝鲜用户使用"]}'
    builds='[
      {"id":"mac-arm","name":"macOS · Apple 芯片","meta":".dmg · 126 MB","href":"#mac-arm","recommended":true,"icon":"i-carbon-apple"},
      {"id":"mac-x64","name":"macOS · Intel","meta":".dmg · 131 MB","href":"#mac-x64","icon":"i-carbon-apple"},
      {"id":"win","name":"Windows · x64","meta":".exe · 118 MB","href":"#win","icon":"i-carbon-grid"},
      {"id":"linux","name":"Linux · x64","meta":".AppImage · 140 MB","href":"#linux","icon":"i-carbon-linux-alt"}
    ]'
  ></tx-version-download-panel>
  <tx-version-history-panel slot="history"
    title="版本历史"
    count-label="共 6 个版本"
    notes-label="更新内容"
    latest='{"id":"1","tag":"v2.4.13-beta.19","channel":"BETA","tone":"preview","date":"7 月 21 日","note":"强化应用图标自愈逻辑，并修复若干构建问题。"}'
    entries='[
      {"id":"2","tag":"v2.4.13-beta.18","channel":"BETA","tone":"preview","date":"7 月 21 日","href":"#b18"},
      {"id":"3","tag":"v2.4.12","channel":"RELEASE","tone":"stable","date":"7 月 12 日","href":"#v2412"},
      {"id":"4","tag":"v2.4.11","channel":"RELEASE","tone":"stable","date":"7 月 3 日","href":"#v2411"}
    ]'
  ></tx-version-history-panel>
</tx-version-capsule>`,
    },
  },
  'virtual-list': {
    tag: 'tx-virtual-list',
    markup: {
      en: `<tx-virtual-list item-height="36" height="240px" items='[
  "Item 1","Item 2","Item 3","Item 4","Item 5","Item 6","Item 7","Item 8","Item 9","Item 10",
  "Item 11","Item 12","Item 13","Item 14","Item 15","Item 16","Item 17","Item 18","Item 19","Item 20",
  "Item 21","Item 22","Item 23","Item 24","Item 25","Item 26","Item 27","Item 28","Item 29","Item 30",
  "Item 31","Item 32","Item 33","Item 34","Item 35","Item 36","Item 37","Item 38","Item 39","Item 40",
  "Item 41","Item 42","Item 43","Item 44","Item 45","Item 46","Item 47","Item 48","Item 49","Item 50"
]'></tx-virtual-list>`,
      zh: `<tx-virtual-list item-height="36" height="240px" items='[
  "项目 1","项目 2","项目 3","项目 4","项目 5","项目 6","项目 7","项目 8","项目 9","项目 10",
  "项目 11","项目 12","项目 13","项目 14","项目 15","项目 16","项目 17","项目 18","项目 19","项目 20",
  "项目 21","项目 22","项目 23","项目 24","项目 25","项目 26","项目 27","项目 28","项目 29","项目 30",
  "项目 31","项目 32","项目 33","项目 34","项目 35","项目 36","项目 37","项目 38","项目 39","项目 40",
  "项目 41","项目 42","项目 43","项目 44","项目 45","项目 46","项目 47","项目 48","项目 49","项目 50"
]'></tx-virtual-list>`,
    },
  },
  'voice-beam': {
    tag: 'tx-voice-beam',
    markup: {
      en: `<tx-voice-beam border-radius="16">
  <tx-card radius="16" padding="24" shadow="none">Ask anything…</tx-card>
</tx-voice-beam>
<tx-voice-beam processing border-radius="16">
  <tx-card radius="16" padding="24" shadow="none">Transcribing…</tx-card>
</tx-voice-beam>`,
      zh: `<tx-voice-beam border-radius="16">
  <tx-card radius="16" padding="24" shadow="none">有什么想问的…</tx-card>
</tx-voice-beam>
<tx-voice-beam processing border-radius="16">
  <tx-card radius="16" padding="24" shadow="none">正在转写…</tx-card>
</tx-voice-beam>`,
    },
  },
  'voice-ring': {
    tag: 'tx-voice-ring',
    markup: {
      en: `<tx-voice-ring type="ring" state="listening" size="172" emotion="calm" theme="dark"
  aria-label="Voice assistant" labels='{"idle":"Idle","listening":"Listening","speaking":"Speaking","processing":"Processing"}'></tx-voice-ring>`,
      zh: `<tx-voice-ring type="ring" state="listening" size="172" emotion="calm" theme="dark"
  aria-label="语音助手" labels='{"idle":"空闲","listening":"正在聆听","speaking":"正在说话","processing":"正在处理"}'></tx-voice-ring>`,
    },
  },
}

function toShowcase({ tag, markup }: ProWcSample): WcShowcasePart {
  return {
    wcTag: tag,
    wcCode: locale => markup[locale],
    mountWc(container, locale) {
      const host = document.createElement('div')
      host.innerHTML = markup[locale]
      container.append(host)
      return () => host.remove()
    },
  }
}

/** Web Components showcases of the Pro Suite; the React half of the ported modules is `PRO_REACT_SHOWCASES`. */
export const PRO_WC_SHOWCASES: Readonly<Record<string, WcShowcasePart>> = Object.fromEntries(
  Object.entries(PRO_WC_SAMPLES).map(([id, sample]) => [id, toShowcase(sample)]),
)
