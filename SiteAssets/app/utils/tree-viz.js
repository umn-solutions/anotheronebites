import { d3 } from '../libs/nofbiz/nofbiz.analytics.js'

const MAX_LEVELS_UP = 2
const MAX_LEVELS_DOWN = 10

// Status -> CSS class key mapping (no hex constants; styles live in app.css)
const STATUS_CLASS_MAP = {
  'In Progress': 'in-progress',
  'Delayed':     'delayed',
  'Pipeline':    'pipeline',
  'On Hold':     'on-hold',
  'Completed':   'completed',
  'Stopped':     'stopped'
}
function statusKey(s) { return STATUS_CLASS_MAP[s] || '' }

// Join truthy class names
function cls(...parts) { return parts.filter(Boolean).join(' ') }

function personName(p) {
  if (!p) return ''
  if (typeof p === 'string') return p
  return p.displayName || p.email || ''
}

// Heuristic char-based clip (~7px per char at 13px sans-serif)
function charClip(text, maxW) {
  const maxChars = Math.floor(maxW / 7)
  if (!text || text.length <= maxChars) return text || ''
  return text.slice(0, Math.max(0, maxChars - 3)) + '...'
}

const childLabel = n => n === 1 ? '1 child' : `${n} children`
const f = v => Math.round(v * 10) / 10

// ===========================================================================
// BUILD TREE DATA
// Traverses up MAX_LEVELS_UP ancestors, recurses down MAX_LEVELS_DOWN.
// LinkedPrograms is a semicolon-separated Note field; use hasLinkedParent for
// all membership checks to avoid missing multi-linked items.
// ===========================================================================

function hasLinkedParent(node, uuid) {
  if (!node.LinkedPrograms) return false
  return node.LinkedPrograms.split(';').some(id => id.trim() === uuid)
}

// ---------------------------------------------------------------------------
// Module-level helpers reused by both buildTreeData and buildForestTreeData
// ---------------------------------------------------------------------------

function _countDirectChildren(uuid, allNodes) {
  return allNodes.filter(n => hasLinkedParent(n, uuid)).length
}

function _toNode(item, allNodes, isCurrent = false, nodeChildren = []) {
  return {
    id: item.UUID,
    title: item.Title,
    type: item._type || 'project',
    status: item.Status || '',
    childCount: _countDirectChildren(item.UUID, allNodes),
    isCurrent,
    children: nodeChildren,
    meta: {
      person: personName(item._type === 'program' ? item.ProgramSponsor : item.ProjectManager),
      personRole: item._type === 'program' ? 'Sponsor' : 'Project manager',
      category: item.ProjectType || '',
      start: item.StartDate || '',
      end: item.ExpectedEndDate || ''
    }
  }
}

function _buildDown(node, depth, visited, allNodes) {
  if (depth <= 0) return _toNode(node, allNodes)
  const nextVisited = new Set(visited)
  nextVisited.add(node.UUID)
  const kids = allNodes.filter(n => hasLinkedParent(n, node.UUID) && !nextVisited.has(n.UUID))
  return _toNode(node, allNodes, false, kids.map(c => _buildDown(c, depth - 1, nextVisited, allNodes)))
}

export function buildTreeData(currentNode, allNodes) {
  const ancestorVisited = new Set([currentNode.UUID])
  const kidsOfCurrent = allNodes.filter(n => hasLinkedParent(n, currentNode.UUID) && !ancestorVisited.has(n.UUID))
  let subtree = _toNode(currentNode, allNodes, true, kidsOfCurrent.map(c => _buildDown(c, MAX_LEVELS_DOWN - 1, ancestorVisited, allNodes)))

  let node = currentNode
  const upVisited = new Set([currentNode.UUID])
  for (let level = 0; level < MAX_LEVELS_UP; level++) {
    // Take first segment of LinkedPrograms as the upward parent UUID
    const parentUUID = (node.LinkedPrograms || '').split(';').map(s => s.trim()).find(id => id) || ''
    if (!parentUUID || parentUUID === node.UUID) break
    const parent = allNodes.find(n => n.UUID === parentUUID) || null
    if (!parent || upVisited.has(parent.UUID)) break
    upVisited.add(parent.UUID)
    const siblings = allNodes.filter(n => hasLinkedParent(n, parent.UUID) && n.UUID !== node.UUID)
    subtree = _toNode(parent, allNodes, false, [
      ...siblings.map(s => _toNode(s, allNodes)),
      subtree
    ])
    node = parent
  }
  return subtree
}

/**
 * Build a synthetic forest root containing all items that have no resolvable
 * parent in allNodes. Used by the global overview umbrella view.
 *
 * Returns a node with type 'root'. The three renderers treat root nodes as
 * non-clickable, non-navigable header nodes with no hover card.
 *
 * @param {Array} allNodes - all items (projects + programs), each tagged with ._type
 * @returns {object} synthetic root node
 */
export function buildForestTreeData(allNodes) {
  const uuidSet = new Set(allNodes.map(n => n.UUID).filter(Boolean))
  const roots = allNodes.filter(n => {
    if (!n.UUID) return false
    const parentUUID = (n.LinkedPrograms || '')
      .split(';')
      .map(s => s.trim())
      .find(id => id && uuidSet.has(id)) || ''
    return !parentUUID
  })
  const children = roots.map(n => _buildDown(n, MAX_LEVELS_DOWN, new Set(), allNodes))
  return {
    id: '__forest_root__',
    title: 'All programs and projects',
    type: 'root',
    status: '',
    childCount: roots.length,
    isCurrent: false,
    children,
    meta: { person: '', personRole: '', category: '', start: '', end: '' }
  }
}

// ===========================================================================
// SHARED: HOVER CARD
// Fixed-position HTML div appended to hostEl (must NOT be a direct body child
// to avoid SPARC pageReset hiding via .nofbiz-reset > * { display:none }).
// Status pill uses app-status--* CSS classes, not inline styles.
// ===========================================================================

function createHoverCard(hostEl) {
  const el = document.createElement('div')
  el.className = 'app-umbrella-hovercard'
  el.hidden = true
  hostEl.appendChild(el)
  let timer = 0

  function place(cx, cy) {
    const ew = 290
    const eh = el.offsetHeight || 180
    const vw = window.innerWidth
    const vh = window.innerHeight
    const left = cx + 16 + ew > vw ? cx - ew - 8 : cx + 16
    const top  = cy + eh > vh      ? cy - eh       : cy
    el.style.setProperty('--x', left + 'px')
    el.style.setProperty('--y', top  + 'px')
  }

  function show(cx, cy, item) {
    if (!item || item.type === 'root') return  // root has no hover card
    clearTimeout(timer)
    timer = setTimeout(() => {
      const isProgram = item.type === 'program'
      const overline  = (isProgram ? 'PROGRAM' : 'PROJECT') + (item.isCurrent ? ' - YOU ARE HERE' : '')
      const rows = [
        [item.meta.personRole, item.meta.person],
        ['Category',      item.meta.category],
        ['Start',         item.meta.start],
        ['Expected end',  item.meta.end],
        item.childCount ? ['Children', String(item.childCount)] : null
      ].filter(Boolean).filter(r => r[1])

      let html = `<div class="app-umbrella-hovercard__overline${isProgram ? ' app-umbrella-hovercard__overline--program' : ''}">${overline}</div>`
      html += `<div class="app-umbrella-hovercard__title">${item.title}</div>`
      if (!isProgram && item.status) {
        const sk = statusKey(item.status)
        const pillClass = cls('app-status-badge', sk ? `app-status--${sk}` : '')
        html += `<span class="${pillClass}">${item.status}</span>`
      }
      if (rows.length) {
        html += '<dl class="app-umbrella-hovercard__rows">'
        rows.forEach(([k, v]) => { html += `<dt>${k}</dt><dd>${v}</dd>` })
        html += '</dl>'
      }
      if (!item.isCurrent) html += '<div class="app-umbrella-hovercard__hint">Click to navigate</div>'
      el.innerHTML = html
      el.hidden = false
      place(cx, cy)
    }, 80)
  }

  return {
    show,
    move: (cx, cy) => { if (!el.hidden) place(cx, cy) },
    hide: () => { clearTimeout(timer); el.hidden = true },
    remove: () => { clearTimeout(timer); if (el.parentNode) el.parentNode.removeChild(el) }
  }
}

// ===========================================================================
// COMPACT ORG CHART (Tree view)
// Orthogonal connectors, 240x72 cards, leaf-block grouping, collapse/expand,
// d3.zoom pan/zoom. All fills/strokes via CSS utility classes (no hex inline).
// ===========================================================================

const COMPACT_THRESHOLD = 2
const COMPACT_COLS      = 4
const COMPACT_MAX_ROWS  = 3
const CARD_W    = 240
const CARD_H    = 72
const COMPACT_W = 200
const COMPACT_H = 44
const BLOCK_PAD    = 12
const BLOCK_HEADER = 30
const BLOCK_GAP    = 8
const GAP_X        = 24
const COUSIN_GAP   = 48
const LEVEL_GAP    = 72
const STUB_H       = 28
const TEXT_PAD     = 10

function makeBlockNode(leaves, expanded = false, parentId = null) {
  const capCells = COMPACT_COLS * COMPACT_MAX_ROWS
  const shown    = expanded ? leaves : (leaves.length > capCells ? leaves.slice(0, capCells - 1) : leaves)
  const overflow = leaves.length - shown.length
  const totalCells = shown.length + (overflow > 0 ? 1 : 0)
  const cols = Math.min(COMPACT_COLS, totalCells)
  const rows = Math.ceil(totalCells / cols)
  return {
    kind: 'block',
    leaves, shown, overflow,
    parentId,
    w: BLOCK_PAD * 2 + cols * COMPACT_W + (cols - 1) * BLOCK_GAP,
    h: BLOCK_PAD + BLOCK_HEADER + rows * COMPACT_H + (rows - 1) * BLOCK_GAP,
    children: []
  }
}

function makeDisplayNode(it, collapsed, expandedBlocks) {
  const hasKids    = it.children.length > 0
  const isCollapsed = collapsed.has(it.id)

  if (!hasKids || isCollapsed) {
    return {
      kind: 'item', item: it,
      w: CARD_W, h: CARD_H, children: [],
      toggle: hasKids ? { count: it.children.length, collapsed: true } : null
    }
  }

  const kids    = it.children
  const leaves  = kids.filter(c => c.children.length === 0 && !c.isCurrent)
  const branches = kids.filter(c => c.children.length > 0 || c.isCurrent)

  if (kids.length > COMPACT_THRESHOLD && leaves.length >= 2) {
    const blockExpanded = expandedBlocks.has(it.id)
    return {
      kind: 'item', item: it,
      w: CARD_W, h: CARD_H,
      children: [makeBlockNode(leaves, blockExpanded, it.id), ...branches.map(b => makeDisplayNode(b, collapsed, expandedBlocks))],
      toggle: { count: kids.length, collapsed: false }
    }
  }

  return {
    kind: 'item', item: it,
    w: CARD_W, h: CARD_H,
    children: kids.map(c => makeDisplayNode(c, collapsed, expandedBlocks)),
    toggle: kids.length ? { count: kids.length, collapsed: false } : null
  }
}

function layoutCompact(displayRoot) {
  const root = d3.hierarchy(displayRoot, d => d.children)
  d3.tree()
    .nodeSize([1, 1])
    .separation((a, b) =>
      a.data.w / 2 + b.data.w / 2 + (a.parent === b.parent ? GAP_X : COUSIN_GAP)
    )(root)

  const rowH = []
  root.each(n => { rowH[n.depth] = Math.max(rowH[n.depth] || 0, n.data.h) })
  const rowTop = [0]
  for (let d = 1; d < rowH.length; d++) rowTop[d] = rowTop[d - 1] + rowH[d - 1] + LEVEL_GAP
  root.each(n => { n.top = rowTop[n.depth]; n.rowBottom = rowTop[n.depth] + rowH[n.depth] })
  return root
}

export function renderCompactOrgChart(mountEl, treeData, onNodeClick, hoverHost) {
  const collapsed = new Set()
  const expandedBlocks = new Set()  // parent node IDs whose "+N more" block is fully expanded
  let currentTransform = d3.zoomIdentity
  let zoomRef  = null
  let svgRef   = null
  let gRef     = null
  let bounds   = null
  const hover  = createHoverCard(hoverHost || mountEl)

  function nodeCardClass(it) {
    const isP = it.type === 'program'
    if (isP) return cls('app-svg-fill-brand-selected', it.isCurrent ? 'app-svg-stroke-brand' : 'app-svg-stroke-tint')
    return cls('app-svg-fill-base', it.isCurrent ? 'app-svg-stroke-fg' : 'app-svg-stroke-default')
  }

  function drawBlockCell(parent, it, cx, cy) {
    const cg = parent.append('g')
      .attr('transform', `translate(${f(cx)},${f(cy)})`)
      .style('cursor', it.isCurrent ? 'default' : 'pointer')
      .on('click', event => { event.stopPropagation(); if (!it.isCurrent) onNodeClick(it) })
      .on('mouseover', event => hover.show(event.clientX, event.clientY, it))
      .on('mousemove', event => hover.move(event.clientX, event.clientY))
      .on('mouseout', () => hover.hide())

    cg.append('rect')
      .attr('width', COMPACT_W).attr('height', COMPACT_H)
      .attr('rx', 4).attr('ry', 4)
      .attr('class', nodeCardClass(it))
      .attr('stroke-width', it.isCurrent ? 2.5 : 1.5)

    const mid = COMPACT_H / 2
    cg.append('text')
      .attr('x', 8).attr('y', mid - 3)
      .attr('class', 'app-svg-text-fg')
      .attr('font-size', '13px')
      .text(charClip(it.title, COMPACT_W - 16))

    const secTxt = it.type === 'program'
      ? (it.childCount ? (it.childCount === 1 ? '1 child' : `${it.childCount} ch.`) : '')
      : (it.status || '')
    const sk = statusKey(it.status)
    cg.append('text')
      .attr('x', 8).attr('y', mid + 12)
      .attr('class', cls(it.type === 'project' && sk ? `app-svg-status--${sk}` : '', 'app-svg-text-muted'))
      .attr('font-size', '11px')
      .text(charClip(secTxt, COMPACT_W - 16))
  }

  function drawBlock(nodesG, disp, nx, ny) {
    const bg = nodesG.append('g').attr('transform', `translate(${f(nx)},${f(ny)})`)

    bg.append('rect')
      .attr('width', disp.w).attr('height', disp.h)
      .attr('rx', 8).attr('ry', 8)
      .attr('class', 'app-svg-fill-subtle app-svg-stroke-default')
      .attr('stroke-width', 1)

    const totalCells = disp.shown.length + (disp.overflow > 0 ? 1 : 0)
    const cols = Math.min(COMPACT_COLS, totalCells)

    bg.append('text')
      .attr('x', BLOCK_PAD).attr('y', 20)
      .attr('class', 'app-svg-text-tertiary')
      .attr('font-size', '10px').attr('font-weight', '600')
      .attr('letter-spacing', '0.08em')
      .text(`${totalCells} ITEMS`)

    disp.shown.forEach((it, i) => {
      const col = i % cols
      const row = Math.floor(i / cols)
      drawBlockCell(bg, it,
        BLOCK_PAD + col * (COMPACT_W + BLOCK_GAP),
        BLOCK_HEADER + row * (COMPACT_H + BLOCK_GAP)
      )
    })

    if (disp.overflow > 0) {
      const i   = disp.shown.length
      const col = i % cols
      const row = Math.floor(i / cols)
      const mg = bg.append('g')
        .attr('transform', `translate(${f(BLOCK_PAD + col * (COMPACT_W + BLOCK_GAP))},${f(BLOCK_HEADER + row * (COMPACT_H + BLOCK_GAP))})`)
      mg.append('rect')
        .attr('width', COMPACT_W).attr('height', COMPACT_H)
        .attr('rx', 4).attr('ry', 4)
        .attr('class', 'app-svg-fill-subtle app-svg-stroke-strong app-svg-stroke-dashed')
        .attr('stroke-width', 1)
      mg.append('text')
        .attr('x', COMPACT_W / 2).attr('y', COMPACT_H / 2 + 5)
        .attr('text-anchor', 'middle')
        .attr('class', 'app-svg-text-brand')
        .attr('font-size', '13px').attr('font-weight', '600')
        .text(`+${disp.overflow} more`)
      // Make the overflow cell clickable to expand the block
      if (disp.parentId != null) {
        mg.style('cursor', 'pointer')
          .attr('role', 'button')
          .attr('tabindex', '0')
          .attr('aria-label', `Show ${disp.overflow} more items`)
          .on('click', event => {
            event.stopPropagation()
            expandedBlocks.add(disp.parentId)
            const saved = currentTransform
            render()
            if (zoomRef && svgRef) d3.select(svgRef).call(zoomRef.transform, saved)
          })
          .on('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              event.stopPropagation()
              expandedBlocks.add(disp.parentId)
              const saved = currentTransform
              render()
              if (zoomRef && svgRef) d3.select(svgRef).call(zoomRef.transform, saved)
            }
          })
      }
    }
  }

  function render() {
    const prevTransform = currentTransform
    while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)

    const displayRoot = makeDisplayNode(treeData, collapsed, expandedBlocks)
    const layoutRoot  = layoutCompact(displayRoot)

    let minX = Infinity, maxX = -Infinity, maxY = 0
    layoutRoot.each(n => {
      const x0 = n.x - n.data.w / 2, x1 = n.x + n.data.w / 2
      if (x0 < minX) minX = x0
      if (x1 > maxX) maxX = x1
      if (n.top + n.data.h > maxY) maxY = n.top + n.data.h
    })

    const OUTER = 48
    const ox    = -minX + OUTER
    const oy    = OUTER
    bounds = { x0: 0, y0: 0, x1: maxX - minX + OUTER * 2, y1: maxY + OUTER * 2 }

    const svgHeight = Math.max(400, bounds.y1)
    svgRef = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svgRef.setAttribute('width', '100%')
    svgRef.setAttribute('height', String(svgHeight))
    svgRef.style.display  = 'block'
    svgRef.style.cursor   = 'grab'
    mountEl.appendChild(svgRef)

    const svg   = d3.select(svgRef)
    gRef        = svg.append('g')
    const linksG = gRef.append('g')
    const nodesG = gRef.append('g')

    // Orthogonal links
    layoutRoot.links().forEach(link => {
      const px     = f(link.source.x + ox)
      const py     = f(link.source.top + link.source.data.h + oy)
      const cx     = f(link.target.x + ox)
      const cy     = f(link.target.top + oy)
      const spineY = f(link.source.rowBottom + STUB_H + oy)
      const isCurrentEdge = link.target.data.kind === 'item'
        && link.target.data.item && link.target.data.item.isCurrent
      const isProgEdge = isCurrentEdge && link.target.data.item.type === 'program'

      linksG.append('path')
        .attr('d', `M${px},${py} V${spineY} H${cx} V${cy}`)
        .attr('class', 'app-svg-stroke-default')
        .attr('fill', 'none').attr('stroke-width', 1)

      if (isCurrentEdge) {
        linksG.append('path')
          .attr('d', `M${cx},${spineY} V${cy}`)
          .attr('class', isProgEdge ? 'app-svg-stroke-brand' : 'app-svg-stroke-fg')
          .attr('fill', 'none').attr('stroke-width', 1)
      }
    })

    // Nodes
    layoutRoot.eachBefore(n => {
      const disp = n.data
      const nx   = f(n.x + ox - disp.w / 2)
      const ny   = f(n.top + oy)

      if (disp.kind === 'block') {
        drawBlock(nodesG, disp, nx, ny)
        return
      }

      const it        = disp.item
      const isProgram = it.type === 'program'

      // Root node: non-navigable header; no card, no click, no hover card
      if (it.type === 'root') {
        const rootG = nodesG.append('g')
          .attr('class', 'app-compact-node')
          .attr('transform', `translate(${nx},${ny})`)
        rootG.append('rect')
          .attr('width', CARD_W).attr('height', CARD_H)
          .attr('rx', 4).attr('ry', 4)
          .attr('class', 'app-svg-fill-subtle app-svg-stroke-subtle')
          .attr('stroke-width', 1)
        rootG.append('text')
          .attr('x', TEXT_PAD).attr('y', 33)
          .attr('class', 'app-svg-text-tertiary')
          .attr('font-size', '14px')
          .text(charClip(it.title, CARD_W - TEXT_PAD * 2))
        return
      }

      const nodeG = nodesG.append('g')
        .attr('class', 'app-compact-node')
        .attr('transform', `translate(${nx},${ny})`)
        .style('cursor', it.isCurrent ? 'default' : 'pointer')

      // Focus ring
      if (it.isCurrent) {
        nodeG.append('rect')
          .attr('x', -3).attr('y', -3)
          .attr('width', CARD_W + 6).attr('height', CARD_H + 6)
          .attr('rx', 7).attr('ry', 7)
          .attr('fill', 'none')
          .attr('class', isProgram ? 'app-svg-stroke-tint' : 'app-svg-stroke-strong')
          .attr('stroke-width', 3)
      }

      // Card background
      nodeG.append('rect')
        .attr('width', CARD_W).attr('height', CARD_H)
        .attr('rx', 4).attr('ry', 4)
        .attr('class', nodeCardClass(it))
        .attr('stroke-width', it.isCurrent ? 2.5 : 1.5)

      // Overline
      const kind = isProgram ? 'PROGRAM' : 'PROJECT'
      nodeG.append('text')
        .attr('x', TEXT_PAD).attr('y', 14)
        .attr('class', isProgram ? 'app-svg-text-brand' : 'app-svg-text-muted')
        .attr('font-size', '10px').attr('font-weight', '600').attr('letter-spacing', '0.08em')
        .text(it.isCurrent ? `${kind} - YOU ARE HERE` : kind)

      // Title
      nodeG.append('text')
        .attr('x', TEXT_PAD).attr('y', 33)
        .attr('class', 'app-svg-text-fg')
        .attr('font-size', '14px')
        .attr('font-weight', it.isCurrent ? '600' : '400')
        .text(charClip(it.title, CARD_W - TEXT_PAD * 2))

      // Secondary line
      const sec = isProgram
        ? (it.childCount ? childLabel(it.childCount) : '')
        : (it.status || '')
      const sk = statusKey(it.status)
      nodeG.append('text')
        .attr('x', TEXT_PAD).attr('y', 56)
        .attr('class', cls(it.type === 'project' && sk ? `app-svg-status--${sk}` : '', 'app-svg-text-muted'))
        .attr('font-size', '12px')
        .text(sec)

      // Hover / click
      nodeG
        .on('mouseover', event => hover.show(event.clientX, event.clientY, it))
        .on('mousemove', event => hover.move(event.clientX, event.clientY))
        .on('mouseout', () => hover.hide())
        .on('click', event => { event.stopPropagation(); if (!it.isCurrent) onNodeClick(it) })

      // Collapse/expand toggle
      if (disp.toggle) {
        const toggleG = nodeG.append('g')
          .attr('transform', `translate(${CARD_W / 2 - 14},${CARD_H - 1})`)
          .style('cursor', 'pointer')
          .attr('role', 'button')
          .attr('tabindex', '0')
          .attr('aria-label', disp.toggle.collapsed ? `Expand ${disp.toggle.count} children` : 'Collapse')
        toggleG.on('click', event => {
            event.stopPropagation()
            hover.hide()
            if (collapsed.has(it.id)) collapsed.delete(it.id)
            else collapsed.add(it.id)
            const saved = currentTransform
            render()
            if (zoomRef && svgRef) d3.select(svgRef).call(zoomRef.transform, saved)
          })
          .on('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              event.stopPropagation()
              hover.hide()
              if (collapsed.has(it.id)) collapsed.delete(it.id)
              else collapsed.add(it.id)
              const saved = currentTransform
              render()
              if (zoomRef && svgRef) d3.select(svgRef).call(zoomRef.transform, saved)
            }
          })
        toggleG.append('rect')
          .attr('width', 28).attr('height', 16).attr('rx', 8).attr('ry', 8)
          .attr('class', 'app-svg-fill-base app-svg-stroke-strong')
          .attr('stroke-width', 1)
        toggleG.append('text')
          .attr('x', 14).attr('y', 11.5)
          .attr('text-anchor', 'middle')
          .attr('class', 'app-svg-text-muted')
          .attr('font-size', '11px').attr('font-weight', '600')
          .text(disp.toggle.collapsed ? `+${disp.toggle.count}` : '-')
      }
    })

    // Pan/zoom
    zoomRef = d3.zoom()
      .scaleExtent([0.15, 2.5])
      .on('zoom', event => {
        currentTransform = event.transform
        gRef.attr('transform', event.transform)
        svgRef.style.cursor = event.transform.k < 0.6 ? 'zoom-in' : 'grab'
      })
    svg.call(zoomRef).on('dblclick.zoom', null)
    svg.call(zoomRef.transform, prevTransform)
  }

  function fitToView() {
    // The deferred first fit can run after a re-render replaced this SVG; d3.zoom
    // cannot measure a detached SVG (relative width), so skip it.
    if (!svgRef || !svgRef.isConnected || !zoomRef || !bounds) return
    const mountW = svgRef.clientWidth || mountEl.clientWidth || 800
    const mountH = parseInt(svgRef.getAttribute('height')) || 400
    const { x0, y0, x1, y1 } = bounds
    const bw = x1 - x0, bh = y1 - y0
    const pad = 40
    const k   = Math.min(1, (mountW - pad * 2) / Math.max(1, bw), (mountH - pad * 2) / Math.max(1, bh))
    const tx  = mountW / 2 - (x0 + bw / 2) * k
    const ty  = pad - y0 * k
    const t   = d3.zoomIdentity.translate(tx, ty).scale(k)
    currentTransform = t
    d3.select(svgRef).call(zoomRef.transform, t)
  }

  render()
  setTimeout(fitToView, 0)

  return {
    cleanup() {
      hover.remove()
      while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)
    },
    fitToView
  }
}

// ===========================================================================
// ZOOMABLE CIRCLE PACKING (Bubble view)
// Square pack (min(mountW, 600)) centered in SVG. d3.zoom for free pan/zoom;
// click-to-focus uses d3.zoom.transform for smooth navigation.
// Labels show only for CHILDREN of the current focus (never the focus itself).
// Fit/Reset both use the zoom behavior.
// ===========================================================================

export function renderBubbleViz(mountEl, treeData, onNodeClick, hoverHost) {
  const hover  = createHoverCard(hoverHost || mountEl)
  let svgRef   = null
  let zoomBhv  = null
  let fitFn    = () => {}

  function render() {
    while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)

    const mountW = mountEl.clientWidth || 800
    // Square pack dimension — capped at 600, minimum 300
    const S = Math.max(300, Math.min(mountW, 600))

    const root = d3.pack()
      .size([S, S])
      .padding(d => d.depth === 0 ? 12 : 4)(
        d3.hierarchy(treeData, d => d.children)
          .sum(() => 1)
          .sort((a, b) => b.value - a.value)
      )

    svgRef = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svgRef.setAttribute('width', '100%')
    svgRef.setAttribute('height', String(S))
    svgRef.setAttribute('viewBox', `0 0 ${S} ${S}`)
    svgRef.style.display = 'block'
    mountEl.appendChild(svgRef)

    const svg   = d3.select(svgRef)
    const zoomG = svg.append('g').attr('class', 'app-bubble-zoom')
    const labelG = svg.append('g').style('pointer-events', 'none')

    let focus       = root
    let currentK    = 1  // current zoom scale for label visibility

    // d3.zoom for free pan/zoom (also drives click-to-focus transitions)
    zoomBhv = d3.zoom()
      .scaleExtent([0.2, 8])
      .on('zoom', event => {
        zoomG.attr('transform', event.transform)
        currentK = event.transform.k
        updateLabels()
        updateCursors()
      })
    svg.call(zoomBhv).on('dblclick.zoom', null)

    // Circles at their packed positions (transform via outer zoom group)
    const node = zoomG.selectAll('circle')
      .data(root.descendants())
      .join('circle')
      .attr('cx', d => d.x)
      .attr('cy', d => d.y)
      .attr('r',  d => d.r)
      .attr('class', d => cls(
        d.data.type === 'program'
          ? (d.children ? 'app-svg-fill-brand-selected-dark' : 'app-svg-fill-brand-selected')
          : (d.children ? 'app-svg-fill-secondary' : 'app-svg-fill-subtle'),
        d.data.isCurrent
          ? (d.data.type === 'program' ? 'app-svg-stroke-brand' : 'app-svg-stroke-fg')
          : (d.data.type === 'program' ? 'app-svg-stroke-tint' : 'app-svg-stroke-default')
      ))
      .attr('stroke-width', d => d.data.isCurrent ? 2.5 : 1)
      .on('mouseover', (event, d) => {
        if (d.data && d.data.type) hover.show(event.clientX, event.clientY, d.data)
      })
      .on('mousemove', event => hover.move(event.clientX, event.clientY))
      .on('mouseout', () => hover.hide())
      .on('click', (event, d) => {
        event.stopPropagation()
        hover.hide()
        if (d === focus) {
          // Clicked focused: navigate to it (but not for root or current item)
          if (!d.data.isCurrent && d.data.type !== 'root') onNodeClick(d.data)
          return
        }
        if (d.parent === focus) {
          if (!d.children) {
            // Leaf child of focus: navigate (but not root)
            if (!d.data.isCurrent && d.data.type !== 'root') onNodeClick(d.data)
          } else {
            // Container child: zoom in to it
            zoomToFocus(d)
          }
        }
      })

    // Labels — only children of focus, never the focus itself; positioned via zoom G
    // We re-create after each focus change, so bind to all descendants initially
    const label = labelG.selectAll('text')
      .data(root.descendants())
      .join('text')
      .attr('dy', '0.35em')
      .attr('text-anchor', 'middle')
      .attr('class', d => d.data.type === 'program' ? 'app-svg-text-brand' : 'app-svg-text-fg')
      .attr('font-weight', d => d.data.isCurrent ? '600' : '400')

    function updateLabels() {
      // Transform labels to match zoom group position (labels are outside zoomG for readability)
      const t = d3.zoomTransform(svgRef)
      label
        .attr('transform', d => {
          const tx = (d.x - 0) * t.k + t.x
          const ty = (d.y - 0) * t.k + t.y
          return `translate(${tx},${ty})`
        })
        .attr('font-size', d => Math.max(8, Math.min(14, d.r * t.k / 4)) + 'px')
        .style('display', d => {
          if (d === focus) return 'none'
          if (d.parent !== focus) return 'none'
          return d.r * t.k > 16 ? 'inline' : 'none'
        })
      label.each(function(d) {
        const displayR = d.r * t.k
        const maxChars = Math.max(3, Math.floor(displayR / 5))
        const title = d.data.title || ''
        d3.select(this).text(title.length > maxChars ? title.slice(0, maxChars - 2) + '..' : title)
      })
    }

    function updateCursors() {
      node.style('cursor', d => {
        if (d === focus) return d.data.isCurrent ? 'default' : 'pointer'
        if (d.parent === focus) return 'pointer'
        return 'default'
      })
    }

    function zoomToFocus(d) {
      focus = d
      // Compute zoom transform so d fills the viewport with a small margin
      const margin = 20
      const targetK = Math.min(S / (d.r * 2 + margin * 2), 4)
      const targetX = S / 2 - d.x * targetK
      const targetY = S / 2 - d.y * targetK
      const t = d3.zoomIdentity.translate(targetX, targetY).scale(targetK)
      svg.transition().duration(600).ease(d3.easeCubicOut)
        .call(zoomBhv.transform, t)
      // updateLabels + updateCursors called automatically by zoom handler
    }

    fitFn = () => {
      focus = root
      svg.transition().duration(400).call(zoomBhv.transform, d3.zoomIdentity)
    }

    // Background click: zoom out to parent
    svg.on('click', () => {
      hover.hide()
      if (focus.parent) zoomToFocus(focus.parent)
    })

    // Hint text
    svg.append('text')
      .attr('x', S / 2).attr('y', S - 8)
      .attr('text-anchor', 'middle')
      .attr('class', 'app-svg-text-tertiary')
      .attr('font-size', '11px')
      .text('Click a circle to zoom in. Click it again, or click an item, to open it. Click the background to zoom out.')

    // Initial state
    updateLabels()
    updateCursors()
  }

  render()

  return {
    cleanup() {
      hover.remove()
      while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)
    },
    fitToView() { fitFn() }
  }
}

// ===========================================================================
// INDENTED TREE (Indented view)
// Pre-order rows, one per item, indented per level. Columns: Status, Owner,
// Expected end. Keyboard-operable toggles and rows.
// ===========================================================================

const INDENT_ROW_H     = 32
const INDENT_ROW_GAP   = 2
const INDENT_PER_LEVEL = 24
const INDENT_TOGGLE_X  = 10
const INDENT_CHIP_X    = 32
const INDENT_TITLE_X   = 48
const INDENT_MIN_TITLE_W = 200
const INDENT_COLS = [
  { key: 'status', label: 'Status',       w: 130 },
  { key: 'person', label: 'Owner',        w: 150 },
  { key: 'end',    label: 'Expected End', w: 110 }
]
const INDENT_COLS_W = INDENT_COLS.reduce((s, c) => s + c.w, 0)

export function renderIndentedTree(mountEl, treeData, onNodeClick, hoverHost) {
  const collapsed = new Set()
  const hover     = createHoverCard(hoverHost || mountEl)

  function render() {
    while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)

    const mountW     = mountEl.clientWidth || 800
    const treeAreaW  = Math.max(INDENT_MIN_TITLE_W, mountW - INDENT_COLS_W - 32)
    const totalW     = treeAreaW + INDENT_COLS_W

    const rows = []
    function walk(node, depth) {
      rows.push({ node, depth })
      if (!collapsed.has(node.id) && node.children.length) {
        node.children.forEach(c => walk(c, depth + 1))
      }
    }
    walk(treeData, 0)

    const headerH  = INDENT_ROW_H + INDENT_ROW_GAP
    const contentH = rows.length * (INDENT_ROW_H + INDENT_ROW_GAP)
    const svgH     = headerH + contentH + 16

    const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svgEl.setAttribute('width',  String(totalW))
    svgEl.setAttribute('height', String(svgH))
    svgEl.style.display = 'block'
    mountEl.appendChild(svgEl)

    const svg = d3.select(svgEl)

    // Header row
    const hdrG = svg.append('g')
    hdrG.append('rect')
      .attr('width', totalW).attr('height', INDENT_ROW_H)
      .attr('class', 'app-svg-fill-subtle app-svg-stroke-subtle')
      .attr('stroke-width', 1)
    hdrG.append('text')
      .attr('x', INDENT_TITLE_X).attr('y', INDENT_ROW_H / 2 + 4)
      .attr('class', 'app-svg-text-tertiary')
      .attr('font-size', '10px').attr('font-weight', '600').attr('letter-spacing', '0.08em')
      .text('NAME')
    let hdrX = treeAreaW
    INDENT_COLS.forEach(col => {
      hdrG.append('text')
        .attr('x', hdrX + 8).attr('y', INDENT_ROW_H / 2 + 4)
        .attr('class', 'app-svg-text-tertiary')
        .attr('font-size', '10px').attr('font-weight', '600').attr('letter-spacing', '0.08em')
        .text(col.label.toUpperCase())
      hdrX += col.w
    })

    // Data rows
    rows.forEach(({ node: it, depth }, rowIndex) => {
      const y         = headerH + rowIndex * (INDENT_ROW_H + INDENT_ROW_GAP)
      const indentX   = depth * INDENT_PER_LEVEL
      const isProgram = it.type === 'program'
      const hasKids   = it.children.length > 0
      const isCollapsed = collapsed.has(it.id)

      const rowG = svg.append('g').attr('transform', `translate(0,${y})`)

      // Root node: simple non-interactive header row
      if (it.type === 'root') {
        rowG.append('rect')
          .attr('width', totalW).attr('height', INDENT_ROW_H)
          .attr('class', 'app-svg-fill-subtle')
          .attr('rx', 3)
        const maxTitleWRoot = treeAreaW - indentX - INDENT_TITLE_X - 12
        rowG.append('text')
          .attr('x', indentX + INDENT_TITLE_X)
          .attr('y', INDENT_ROW_H / 2 + 4.5)
          .attr('class', 'app-svg-text-tertiary')
          .attr('font-size', '13px')
          .text(charClip(it.title, maxTitleWRoot))
        // Collapse/expand toggle for root (it has children)
        if (hasKids) {
          const toggleGR = rowG.append('g')
            .attr('transform', `translate(${indentX + INDENT_TOGGLE_X - 6},${INDENT_ROW_H / 2 - 6})`)
            .style('cursor', 'pointer')
            .attr('role', 'button')
            .attr('tabindex', '0')
            .attr('aria-label', isCollapsed ? 'Expand' : 'Collapse')
          const doToggleR = event => {
            event.stopPropagation()
            hover.hide()
            if (collapsed.has(it.id)) collapsed.delete(it.id)
            else collapsed.add(it.id)
            render()
          }
          toggleGR.on('click', doToggleR)
            .on('keydown', event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                doToggleR(event)
              }
            })
          toggleGR.append('rect')
            .attr('width', 12).attr('height', 12).attr('rx', 2).attr('ry', 2)
            .attr('class', 'app-svg-fill-base app-svg-stroke-strong')
            .attr('stroke-width', 1)
          toggleGR.append('text')
            .attr('x', 6).attr('y', 9.5)
            .attr('text-anchor', 'middle')
            .attr('class', 'app-svg-text-muted')
            .attr('font-size', '10px').attr('font-weight', '600')
            .text(isCollapsed ? '+' : '-')
        }
        return
      }

      // Row background (mutable for hover/focus states)
      const currentBgClass = it.isCurrent
        ? (isProgram ? 'app-svg-fill-brand-selected' : 'app-svg-fill-secondary')
        : 'app-svg-fill-base'
      const rowBg = rowG.append('rect')
        .attr('width', totalW).attr('height', INDENT_ROW_H)
        .attr('class', currentBgClass)
        .attr('rx', 3)

      // Interactive overlay rect — handles click, hover, keyboard for the row
      if (!it.isCurrent) {
        const overlay = rowG.append('rect')
          .attr('width', totalW).attr('height', INDENT_ROW_H)
          .attr('fill', 'transparent')
          .attr('rx', 3)
          .attr('tabindex', '0')
          .attr('role', 'link')
          .attr('aria-label', `Open ${it.type}: ${it.title}`)
          .style('cursor', 'pointer')
          .on('mouseover', event => {
            rowBg.attr('class', 'app-svg-fill-secondary')
            hover.show(event.clientX, event.clientY, it)
          })
          .on('mousemove', event => hover.move(event.clientX, event.clientY))
          .on('mouseout', () => {
            rowBg.attr('class', currentBgClass)
            hover.hide()
          })
          .on('focusin', () => rowBg.attr('class', 'app-svg-fill-secondary'))
          .on('focusout', () => rowBg.attr('class', currentBgClass))
          .on('click', event => { event.stopPropagation(); onNodeClick(it) })
          .on('keydown', event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              onNodeClick(it)
            }
          })
      } else {
        // Current item: hover shows card but no click
        rowG.append('rect')
          .attr('width', totalW).attr('height', INDENT_ROW_H)
          .attr('fill', 'transparent')
          .attr('rx', 3)
          .on('mouseover', event => hover.show(event.clientX, event.clientY, it))
          .on('mousemove', event => hover.move(event.clientX, event.clientY))
          .on('mouseout', () => hover.hide())
      }

      const mid = INDENT_ROW_H / 2

      // Collapse/expand toggle
      if (hasKids) {
        const toggleG = rowG.append('g')
          .attr('transform', `translate(${indentX + INDENT_TOGGLE_X - 6},${mid - 6})`)
          .style('cursor', 'pointer')
          .attr('role', 'button')
          .attr('tabindex', '0')
          .attr('aria-label', isCollapsed ? 'Expand' : 'Collapse')
        const doToggle = event => {
          event.stopPropagation()
          hover.hide()
          if (collapsed.has(it.id)) collapsed.delete(it.id)
          else collapsed.add(it.id)
          render()
        }
        toggleG
          .on('click', doToggle)
          .on('mouseover', event => {
            rowBg.attr('class', 'app-svg-fill-secondary')
            event.stopPropagation()
          })
          .on('mouseout', event => {
            rowBg.attr('class', currentBgClass)
            event.stopPropagation()
          })
          .on('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              doToggle(event)
            }
          })
        toggleG.append('rect')
          .attr('width', 12).attr('height', 12).attr('rx', 2).attr('ry', 2)
          .attr('class', 'app-svg-fill-base app-svg-stroke-strong')
          .attr('stroke-width', 1)
        toggleG.append('text')
          .attr('x', 6).attr('y', 9.5)
          .attr('text-anchor', 'middle')
          .attr('class', 'app-svg-text-muted')
          .attr('font-size', '10px').attr('font-weight', '600')
          .text(isCollapsed ? '+' : '-')
      }

      // Type chip
      rowG.append('rect')
        .attr('x', indentX + INDENT_CHIP_X - 5)
        .attr('y', mid - 5)
        .attr('width', 10).attr('height', 10).attr('rx', 2).attr('ry', 2)
        .attr('class', isProgram
          ? 'app-svg-fill-brand-selected app-svg-stroke-brand'
          : 'app-svg-fill-base app-svg-stroke-strong')
        .attr('stroke-width', 1.5)

      // Title
      const maxTitleW = treeAreaW - indentX - INDENT_TITLE_X - 12
      rowG.append('text')
        .attr('x', indentX + INDENT_TITLE_X)
        .attr('y', mid + 4.5)
        .attr('class', 'app-svg-text-fg')
        .attr('font-size', '13px')
        .attr('font-weight', it.isCurrent ? '600' : '400')
        .text(charClip(it.title, maxTitleW))

      // Column separator
      rowG.append('line')
        .attr('x1', treeAreaW).attr('y1', 0)
        .attr('x2', treeAreaW).attr('y2', INDENT_ROW_H)
        .attr('class', 'app-svg-stroke-subtle')
        .attr('stroke-width', 1)

      // Columns
      let colX = treeAreaW
      INDENT_COLS.forEach(col => {
        let val = ''
        let textClass = 'app-svg-text-muted'
        if (col.key === 'status') {
          val = isProgram ? childLabel(it.childCount) : (it.status || '')
          if (!isProgram && it.status) {
            const sk = statusKey(it.status)
            if (sk) textClass = `app-svg-status--${sk}`
          }
        } else if (col.key === 'person') {
          val = it.meta.person || ''
        } else if (col.key === 'end') {
          val = it.meta.end || ''
        }
        rowG.append('text')
          .attr('x', colX + 8).attr('y', mid + 4.5)
          .attr('class', textClass)
          .attr('font-size', '12px')
          .text(charClip(val, col.w - 16))
        colX += col.w
      })
    })
  }

  mountEl.style.overflowX = 'auto'
  render()

  return {
    cleanup() {
      hover.remove()
      mountEl.style.overflowX = ''
      while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)
    },
    fitToView() {}  // indented view scrolls; no zoom
  }
}
