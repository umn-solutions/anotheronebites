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
 * @param {object} opts.treeData   - Root node from buildTreeData
 * @param {function} opts.onNodeClick - Called with node data on navigation click
 * @returns {{ panel: Container, onActivate: function, onDeactivate: function }}
 */
export function createUmbrellaViews({ treeData, onNodeClick }) {
  let activeView = DEFAULT_VIEW
  let currentResult = null   // { cleanup, fitToView } from active renderer
  let mountEl = null         // raw DOM element for D3 mount
  let isActive = false

  // Unique mount id per instance
  const mountId = 'umbrella-mount-' + Math.random().toString(36).slice(2, 8)

  // ---- Segmented view switcher ----
  const segBtns = {}

  function activateView(key) {
    activeView = key

    // Update button styles
    VIEWS.forEach(v => {
      const btn = segBtns[v.key]
      if (!btn) return
      if (v.key === key) {
        btn.class = 'app-view-seg__btn app-view-seg__btn--active'
      } else {
        btn.class = 'app-view-seg__btn'
      }
    })

    if (!isActive || !mountEl) return
    renderActiveView()
  }

  function renderActiveView() {
    if (!mountEl) return
    if (currentResult) {
      currentResult.cleanup()
      currentResult = null
    }

    const renderer = {
      tree:     renderCompactOrgChart,
      bubble:   renderBubbleViz,
      indented: renderIndentedTree
    }[activeView]

    if (!renderer) return

    try {
      currentResult = renderer(mountEl, treeData, onNodeClick)
    } catch (err) {
      console.error('[UmbrellaViews] renderer failed', { view: activeView, err })
    }
  }

  // Build segmented control buttons
  VIEWS.forEach(v => {
    segBtns[v.key] = new Button(v.label, {
      class: v.key === DEFAULT_VIEW ? 'app-view-seg__btn app-view-seg__btn--active' : 'app-view-seg__btn',
      onClickHandler: () => activateView(v.key)
    })
  })

  const viewSwitcher = new Container(
    VIEWS.map(v => segBtns[v.key]),
    { class: 'app-view-seg', role: 'group', 'aria-label': 'View' }
  )

  // ---- Fit / Reset buttons ----
  const fitBtn = new Button('Fit to view', {
    class: 'app-view-ctrl__btn',
    onClickHandler: () => {
      if (currentResult && currentResult.fitToView) currentResult.fitToView()
    }
  })

  const resetBtn = new Button('Reset', {
    class: 'app-view-ctrl__btn',
    onClickHandler: () => {
      if (!mountEl) return
      const saved = activeView
      activeView = ''           // force re-render
      activeView = saved
      renderActiveView()
    }
  })

  const controls = new Container([viewSwitcher, fitBtn, resetBtn], { class: 'app-view-toolbar' })

  // ---- Mount container ----
  const mountContainer = new Container([], { class: 'app-tree-mount', id: mountId })

  // ---- Legend ----
  const legend = new Container([
    new Container([
      new Text('', { type: 'span', class: 'app-tree-legend__dot app-tree-legend__dot--program' }),
      new Text('Program', { type: 'span', class: 'app-tree-legend__label' })
    ], { class: 'app-tree-legend__item' }),
    new Container([
      new Text('', { type: 'span', class: 'app-tree-legend__dot app-tree-legend__dot--project' }),
      new Text('Project', { type: 'span', class: 'app-tree-legend__label' })
    ], { class: 'app-tree-legend__item' }),
    new Container([
      new Text('', { type: 'span', class: 'app-tree-legend__dot app-tree-legend__dot--current' }),
      new Text('Current item', { type: 'span', class: 'app-tree-legend__label' })
    ], { class: 'app-tree-legend__item' })
  ], { class: 'app-tree-legend' })

  // ---- Toolbar row: controls + legend ----
  const toolbarRow = new Container([controls, legend], { class: 'app-umbrella-toolbar' })

  // ---- Main panel ----
  const panel = new Container([toolbarRow, mountContainer], { class: 'app-umbrella-panel' })

  // ---- Lifecycle ----
  function onActivate() {
    isActive = true
    setTimeout(() => {
      mountEl = document.getElementById(mountId)
      if (mountEl) renderActiveView()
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
