/**
 * Shared umbrella view panel used by both project detail and program detail routes.
 *
 * Returns a SPARC Container panel with a segmented view switcher (Tree, Bubble,
 * Indented) plus Fit / Reset buttons, and mount/unmount lifecycle methods.
 *
 * Usage:
 *   const { panel, onActivate, onDeactivate } = createUmbrellaViews({ treeData, onNodeClick })
 *   // include `panel` in the umbrella tab View
 *   // call onActivate() when the umbrella tab becomes active
 *   // call onDeactivate() when any other tab becomes active
 */
import { Container, Text, Button } from '../libs/nofbiz/nofbiz.base.js'
import { renderCompactOrgChart, renderBubbleViz, renderIndentedTree } from './tree-viz.js'

const VIEWS = [
  { key: 'tree',     label: 'Tree' },
  { key: 'bubble',  label: 'Bubble' },
  { key: 'indented', label: 'Indented' }
]

const DEFAULT_VIEW = 'tree'

/**
 * @param {object} opts
 * @param {object} opts.treeData                       - Root node from buildTreeData or buildForestTreeData
 * @param {function} opts.onNodeClick                  - Called with node data on navigation click
 * @param {object} [opts.options]                      - Display options
 * @param {boolean} [opts.options.showCurrentItemLegend=true] - Whether to show the "Current item" legend entry
 * @returns {{ panel: Container, onActivate: function, onDeactivate: function }}
 */
export function createUmbrellaViews({ treeData, onNodeClick, options = {} }) {
  const { showCurrentItemLegend = true } = options
  let activeView    = DEFAULT_VIEW
  let currentResult = null   // { cleanup, fitToView } from active renderer
  let mountEl       = null   // raw DOM element for D3 mount
  let isActive      = false

  // Unique mount id per instance
  const mountId = 'umbrella-mount-' + Math.random().toString(36).slice(2, 8)

  // ---- Segmented view switcher ----
  // Buttons are rebuilt via .children setter so DOM updates reliably (btn.class
  // only triggers _refresh which may not propagate to the browser in all SPARC
  // versions). aria-pressed is set via .instance after the new children render.

  function buildSwitcherBtns() {
    return VIEWS.map(v => {
      const isAct = v.key === activeView
      return new Button(v.label, {
        class: isAct ? 'app-view-seg__btn app-view-seg__btn--active' : 'app-view-seg__btn',
        onClickHandler: () => activateView(v.key)
      })
    })
  }

  let switcherBtns = buildSwitcherBtns()

  const viewSwitcher = new Container(switcherBtns, {
    class: 'app-view-seg',
    role: 'group',
    'aria-label': 'View'
  })

  // ---- Fit / Reset buttons ----
  const fitBtn = new Button('Fit to view', {
    class: 'app-btn-secondary app-btn-secondary--card',
    onClickHandler: () => {
      if (currentResult && currentResult.fitToView) currentResult.fitToView()
    }
  })

  const resetBtn = new Button('Reset', {
    class: 'app-btn-secondary app-btn-secondary--card',
    onClickHandler: () => {
      if (!mountEl) return
      // Force full re-render of the active view
      if (currentResult) {
        currentResult.cleanup()
        currentResult = null
      }
      doRender()
    }
  })

  // Controls container — Fit/Reset hidden when Indented view is active
  // (Indented scrolls rather than panning, so zoom controls do not apply)
  const controls = new Container([viewSwitcher, fitBtn, resetBtn], { class: 'app-view-toolbar' })

  function updateControls() {
    if (activeView === 'indented') {
      controls.children = [viewSwitcher]
    } else {
      controls.children = [viewSwitcher, fitBtn, resetBtn]
    }
  }

  // Reflects the active view for assistive tech; buttons must be rendered first.
  function applyAriaPressed() {
    switcherBtns.forEach((btn, i) => {
      if (btn.instance) {
        btn.instance.attr('aria-pressed', String(VIEWS[i].key === activeView))
      }
    })
  }

  function activateView(key) {
    activeView = key

    // Rebuild buttons so DOM reflects new active state
    switcherBtns = buildSwitcherBtns()
    viewSwitcher.children = switcherBtns

    // Apply aria-pressed after SPARC renders the new children
    setTimeout(applyAriaPressed, 0)

    updateControls()

    if (!isActive || !mountEl) return
    doRender()
  }

  function doRender() {
    if (!mountEl) return
    if (currentResult) {
      currentResult.cleanup()
      currentResult = null
    }

    // hoverHost must be inside the SPARC component tree (not body) to avoid
    // .nofbiz-reset > * { display:none } hiding it.
    const hoverHost = mountEl.parentNode || mountEl

    const renderer = {
      tree:     renderCompactOrgChart,
      bubble:   renderBubbleViz,
      indented: renderIndentedTree
    }[activeView]

    if (!renderer) return

    try {
      currentResult = renderer(mountEl, treeData, onNodeClick, hoverHost)
    } catch (err) {
      console.error('[UmbrellaViews] renderer failed', { view: activeView, err })
    }
  }

  // ---- Mount container ----
  const mountContainer = new Container([], { class: 'app-tree-mount', id: mountId })

  // ---- Legend ----
  const legendItems = [
    new Container([
      new Text('', { type: 'span', class: 'app-tree-legend__dot app-tree-legend__dot--program' }),
      new Text('Program', { type: 'span', class: 'app-tree-legend__label' })
    ], { class: 'app-tree-legend__item' }),
    new Container([
      new Text('', { type: 'span', class: 'app-tree-legend__dot app-tree-legend__dot--project' }),
      new Text('Project', { type: 'span', class: 'app-tree-legend__label' })
    ], { class: 'app-tree-legend__item' }),
  ]
  if (showCurrentItemLegend) {
    legendItems.push(new Container([
      new Text('', { type: 'span', class: 'app-tree-legend__dot app-tree-legend__dot--current' }),
      new Text('Current item', { type: 'span', class: 'app-tree-legend__label' })
    ], { class: 'app-tree-legend__item' }))
  }
  const legend = new Container(legendItems, { class: 'app-tree-legend' })

  // ---- Toolbar row: controls + legend ----
  const toolbarRow = new Container([controls, legend], { class: 'app-umbrella-toolbar' })

  // ---- Main panel ----
  const panel = new Container([toolbarRow, mountContainer], { class: 'app-umbrella-panel' })

  // Override panel.remove() so cleanup runs even when Router navigates away
  // (Router calls panel.remove() on route teardown, bypassing onDeactivate).
  const _origRemove = panel.remove.bind(panel)
  panel.remove = function () {
    onDeactivate()
    return _origRemove()
  }

  // ---- Lifecycle ----
  function onActivate() {
    isActive = true
    setTimeout(() => {
      mountEl = document.getElementById(mountId)
      if (mountEl) {
        updateControls()
        applyAriaPressed()
        doRender()
      }
    }, 0)
  }

  function onDeactivate() {
    isActive = false
    if (currentResult) {
      currentResult.cleanup()
      currentResult = null
    }
  }

  return { panel, onActivate, onDeactivate }
}
