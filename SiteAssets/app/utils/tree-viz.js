import { d3 } from '../libs/nofbiz/nofbiz.analytics.js'

const MAX_LEVELS_UP = 2
const MAX_LEVELS_DOWN = 10

// Status palette — matches app.css --app-status-* tokens
const STATUS_COLORS = {
  'In Progress': { bg: '#dbeafe', fg: '#1e40af' },
  Delayed:       { bg: '#fef3c7', fg: '#92400e' },
  Pipeline:      { bg: '#ede9fe', fg: '#5b21b6' },
  'On Hold':     { bg: '#ffedd5', fg: '#9a3412' },
  Completed:     { bg: '#dcfce7', fg: '#166534' },
  Stopped:       { bg: '#fee2e2', fg: '#991b1b' }
}
const statusColor = s => STATUS_COLORS[s] || { bg: '#f5f5f5', fg: '#616161' }
const childLabel = n => n === 1 ? '1 child' : `${n} children`
const f = v => Math.round(v * 10) / 10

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

// ===========================================================================
// BUILD TREE DATA
// Traverses up MAX_LEVELS_UP ancestors, recurses down MAX_LEVELS_DOWN.
// Every node gets a real childCount and a meta object for hover cards.
// The sibling childCount fix is preserved: siblings at ancestor levels call
// countDirectChildren to get their true count.
// ===========================================================================

export function buildTreeData(currentNode, allNodes) {
  const countDirectChildren = uuid => allNodes.filter(n => n.LinkedPrograms === uuid).length

  const toNode = (item, isCurrent = false, nodeChildren = []) => ({
    id: item.UUID,
    title: item.Title,
    type: item._type || 'project',
    status: item.Status || '',
    childCount: countDirectChildren(item.UUID),
    isCurrent,
    children: nodeChildren,
    meta: {
      person: personName(item._type === 'program' ? item.ProgramSponsor : item.ProjectManager),
      personRole: item._type === 'program' ? 'Sponsor' : 'Project manager',
      category: item.ProjectType || '',
      start: item.StartDate || '',
      end: item.ExpectedEndDate || ''
    }
  })

  function buildDown(node, depth, visited) {
    if (depth <= 0) return toNode(node)
    const nextVisited = new Set(visited)
    nextVisited.add(node.UUID)
    const kids = allNodes.filter(n => n.LinkedPrograms === node.UUID && !nextVisited.has(n.UUID))
    return toNode(node, false, kids.map(c => buildDown(c, depth - 1, nextVisited)))
  }

  const ancestorVisited = new Set([currentNode.UUID])
  const kidsOfCurrent = allNodes.filter(n => n.LinkedPrograms === currentNode.UUID && !ancestorVisited.has(n.UUID))
  let subtree = toNode(currentNode, true, kidsOfCurrent.map(c => buildDown(c, MAX_LEVELS_DOWN - 1, ancestorVisited)))

  let node = currentNode
  const upVisited = new Set([currentNode.UUID])
  for (let level = 0; level < MAX_LEVELS_UP; level++) {
    if (!node.LinkedPrograms || node.LinkedPrograms === node.UUID) break
    const parent = allNodes.find(n => n.UUID === node.LinkedPrograms) || null
    if (!parent || upVisited.has(parent.UUID)) break
    upVisited.add(parent.UUID)
    const siblings = allNodes.filter(n => n.LinkedPrograms === parent.UUID && n.UUID !== node.UUID)
    subtree = toNode(parent, false, [
      ...siblings.map(s => toNode(s)),
      subtree
    ])
    node = parent
  }
  return subtree
}

// ===========================================================================
// SHARED: HOVER CARD
// Fixed-position HTML div appended to body. Positioned via CSS custom props.
// ===========================================================================

function createHoverCard() {
  const el = document.createElement('div')
  el.className = 'app-umbrella-hovercard'
  el.hidden = true
  document.body.appendChild(el)
  let timer = 0

  function place(cx, cy) {
    const ew = 290
    const eh = el.offsetHeight || 180
    const vw = window.innerWidth
    const vh = window.innerHeight
    const left = cx + 16 + ew > vw ? cx - ew - 8 : cx + 16
    const top = cy + eh > vh ? cy - eh : cy
    el.style.setProperty('--x', left + 'px')
    el.style.setProperty('--y', top + 'px')
  }

  function show(cx, cy, item) {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const isProgram = item.type === 'program'
      const sc = statusColor(item.status)
      const overline = (isProgram ? 'PROGRAM' : 'PROJECT') + (item.isCurrent ? ' - YOU ARE HERE' : '')
      const rows = [
        [item.meta.personRole, item.meta.person],
        ['Category', item.meta.category],
        ['Start', item.meta.start],
        ['Expected end', item.meta.end],
        item.childCount ? ['Children', String(item.childCount)] : null
      ].filter(Boolean).filter(r => r[1])

      let html = `<div class="app-umbrella-hovercard__overline${isProgram ? ' app-umbrella-hovercard__overline--program' : ''}">${overline}</div>`
      html += `<div class="app-umbrella-hovercard__title">${item.title}</div>`
      if (!isProgram && item.status) {
        html += `<span class="app-umbrella-hovercard__pill" style="background:${sc.bg};color:${sc.fg}">${item.status}</span>`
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
// COMPACT ORG CHART (Tree view — variant 3)
// Orthogonal connectors, 240x72 cards, leaf children grouped into a grid
// block when parent has > COMPACT_THRESHOLD children, collapse/expand
// toggles, pan/zoom via d3.zoom, hover card, animated transitions.
// ===========================================================================

const COMPACT_THRESHOLD = 2
const COMPACT_COLS = 4
const COMPACT_MAX_ROWS = 3
const CARD_W = 240
const CARD_H = 72
const COMPACT_W = 200
const COMPACT_H = 44
const BLOCK_PAD = 12
const BLOCK_HEADER = 30
const BLOCK_GAP = 8
const GAP_X = 24
const COUSIN_GAP = 48
const LEVEL_GAP = 72
const STUB_H = 28
const TEXT_PAD = 10

function makeBlockNode(leaves) {
  const capCells = COMPACT_COLS * COMPACT_MAX_ROWS
  const shown = leaves.length > capCells ? leaves.slice(0, capCells - 1) : leaves
  const overflow = leaves.length - shown.length
  const totalCells = shown.length + (overflow > 0 ? 1 : 0)
  const cols = Math.min(COMPACT_COLS, totalCells)
  const rows = Math.ceil(totalCells / cols)
  return {
    kind: 'block',
    leaves, shown, overflow,
    w: BLOCK_PAD * 2 + cols * COMPACT_W + (cols - 1) * BLOCK_GAP,
    h: BLOCK_PAD + BLOCK_HEADER + rows * COMPACT_H + (rows - 1) * BLOCK_GAP,
    children: []
  }
}

function makeDisplayNode(it, collapsed) {
  const hasKids = it.children.length > 0
  const isCollapsed = collapsed.has(it.id)

  if (!hasKids || isCollapsed) {
    return {
      kind: 'item', item: it,
      w: CARD_W, h: CARD_H, children: [],
      toggle: hasKids ? { count: it.children.length, collapsed: true } : null
    }
  }

  const kids = it.children
  // Leaves: children with no descendants and not the current item
  const leaves = kids.filter(c => c.children.length === 0 && !c.isCurrent)
  const branches = kids.filter(c => c.children.length > 0 || c.isCurrent)

  if (kids.length > COMPACT_THRESHOLD && leaves.length >= 2) {
    return {
      kind: 'item', item: it,
      w: CARD_W, h: CARD_H,
      children: [makeBlockNode(leaves), ...branches.map(b => makeDisplayNode(b, collapsed))],
      toggle: { count: kids.length, collapsed: false }
    }
  }

  return {
    kind: 'item', item: it,
    w: CARD_W, h: CARD_H,
    children: kids.map(c => makeDisplayNode(c, collapsed)),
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

export function renderCompactOrgChart(mountEl, treeData, onNodeClick) {
  const collapsed = new Set()
  let currentTransform = d3.zoomIdentity
  let zoomRef = null
  let svgRef = null
  let gRef = null
  let bounds = null
  const hover = createHoverCard()

  function drawBlockCell(parent, it, cx, cy, cols) {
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
      .attr('fill', it.type === 'program' ? '#E6F4EE' : '#ffffff')
      .attr('stroke', it.type === 'program' ? '#8BC8AA' : '#d1d1d1')
      .attr('stroke-width', 1.5)

    const mid = COMPACT_H / 2
    cg.append('text')
      .attr('x', 8).attr('y', mid - 3)
      .attr('fill', '#242424').attr('font-size', '13px')
      .text(charClip(it.title, COMPACT_W - 16))

    const secTxt = it.type === 'program'
      ? (it.childCount ? (it.childCount === 1 ? '1 child' : `${it.childCount} ch.`) : '')
      : (it.status || '')
    cg.append('text')
      .attr('x', 8).attr('y', mid + 12)
      .attr('fill', it.type === 'project' ? statusColor(it.status).fg : '#616161')
      .attr('font-size', '11px')
      .text(charClip(secTxt, COMPACT_W - 16))
  }

  function drawBlock(nodesG, disp, nx, ny) {
    const bg = nodesG.append('g').attr('transform', `translate(${f(nx)},${f(ny)})`)

    bg.append('rect')
      .attr('width', disp.w).attr('height', disp.h)
      .attr('rx', 8).attr('ry', 8)
      .attr('fill', '#fafafa').attr('stroke', '#d1d1d1').attr('stroke-width', 1)

    const totalCells = disp.shown.length + (disp.overflow > 0 ? 1 : 0)
    const cols = Math.min(COMPACT_COLS, totalCells)

    bg.append('text')
      .attr('x', BLOCK_PAD).attr('y', 20)
      .attr('fill', '#8a8a8a').attr('font-size', '10px').attr('font-weight', '600')
      .attr('letter-spacing', '0.08em')
      .text(`${totalCells} ITEMS`)

    disp.shown.forEach((it, i) => {
      const col = i % cols
      const row = Math.floor(i / cols)
      drawBlockCell(bg, it,
        BLOCK_PAD + col * (COMPACT_W + BLOCK_GAP),
        BLOCK_HEADER + row * (COMPACT_H + BLOCK_GAP),
        cols
      )
    })

    if (disp.overflow > 0) {
      const i = disp.shown.length
      const col = i % cols
      const row = Math.floor(i / cols)
      const mg = bg.append('g')
        .attr('transform', `translate(${f(BLOCK_PAD + col * (COMPACT_W + BLOCK_GAP))},${f(BLOCK_HEADER + row * (COMPACT_H + BLOCK_GAP))})`)
      mg.append('rect')
        .attr('width', COMPACT_W).attr('height', COMPACT_H)
        .attr('rx', 4).attr('ry', 4)
        .attr('fill', '#fafafa').attr('stroke', '#ababab').attr('stroke-width', 1)
        .attr('stroke-dasharray', '4 3')
      mg.append('text')
        .attr('x', COMPACT_W / 2).attr('y', COMPACT_H / 2 + 5)
        .attr('text-anchor', 'middle')
        .attr('fill', '#00965E').attr('font-size', '13px').attr('font-weight', '600')
        .text(`+${disp.overflow} more`)
    }
  }

  function render() {
    const prevTransform = currentTransform
    while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)

    const displayRoot = makeDisplayNode(treeData, collapsed)
    const layoutRoot = layoutCompact(displayRoot)

    // Compute content bounds for offset and fitToView
    let minX = Infinity, maxX = -Infinity, maxY = 0
    layoutRoot.each(n => {
      const x0 = n.x - n.data.w / 2
      const x1 = n.x + n.data.w / 2
      if (x0 < minX) minX = x0
      if (x1 > maxX) maxX = x1
      if (n.top + n.data.h > maxY) maxY = n.top + n.data.h
    })

    const OUTER = 48
    const ox = -minX + OUTER  // content origin in scene space
    const oy = OUTER
    bounds = { x0: 0, y0: 0, x1: maxX - minX + OUTER * 2, y1: maxY + OUTER * 2 }

    const svgHeight = Math.max(400, bounds.y1)
    svgRef = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svgRef.setAttribute('width', '100%')
    svgRef.setAttribute('height', String(svgHeight))
    svgRef.style.display = 'block'
    svgRef.style.cursor = 'grab'
    svgRef.style.fontFamily = "'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif"
    mountEl.appendChild(svgRef)

    const svg = d3.select(svgRef)
    gRef = svg.append('g')

    const linksG = gRef.append('g')
    const nodesG = gRef.append('g')

    // Draw orthogonal links
    layoutRoot.links().forEach(link => {
      const px = f(link.source.x + ox)
      const py = f(link.source.top + link.source.data.h + oy)
      const cx = f(link.target.x + ox)
      const cy = f(link.target.top + oy)
      const spineY = f(link.source.rowBottom + STUB_H + oy)
      const isCurrentEdge = link.target.data.kind === 'item' && link.target.data.item && link.target.data.item.isCurrent
      const edgeColor = isCurrentEdge
        ? (link.target.data.item.type === 'program' ? '#00965E' : '#333333')
        : '#d1d1d1'

      linksG.append('path')
        .attr('d', `M${px},${py} V${spineY} H${cx} V${cy}`)
        .attr('fill', 'none')
        .attr('stroke', '#d1d1d1')
        .attr('stroke-width', 1)

      // Current-path stub in accent color
      if (isCurrentEdge) {
        linksG.append('path')
          .attr('d', `M${cx},${spineY} V${cy}`)
          .attr('fill', 'none')
          .attr('stroke', edgeColor)
          .attr('stroke-width', 1)
      }
    })

    // Draw nodes
    layoutRoot.eachBefore(n => {
      const disp = n.data
      const nx = f(n.x + ox - disp.w / 2)
      const ny = f(n.top + oy)

      if (disp.kind === 'block') {
        drawBlock(nodesG, disp, nx, ny)
        return
      }

      const it = disp.item
      const isProgram = it.type === 'program'

      const nodeG = nodesG.append('g')
        .attr('transform', `translate(${nx},${ny})`)
        .style('cursor', it.isCurrent ? 'default' : 'pointer')

      // Focus ring for current node
      if (it.isCurrent) {
        nodeG.append('rect')
          .attr('x', -3).attr('y', -3)
          .attr('width', CARD_W + 6).attr('height', CARD_H + 6)
          .attr('rx', 7).attr('ry', 7)
          .attr('fill', 'none')
          .attr('stroke', isProgram ? '#8BC8AA' : '#c0c0c0')
          .attr('stroke-width', 3)
      }

      nodeG.append('rect')
        .attr('width', CARD_W).attr('height', CARD_H)
        .attr('rx', 4).attr('ry', 4)
        .attr('fill', isProgram ? '#E6F4EE' : '#ffffff')
        .attr('stroke', isProgram
          ? (it.isCurrent ? '#00965E' : '#8BC8AA')
          : (it.isCurrent ? '#333333' : '#d1d1d1'))
        .attr('stroke-width', it.isCurrent ? 2.5 : 1.5)

      // Overline
      const kind = isProgram ? 'PROGRAM' : 'PROJECT'
      nodeG.append('text')
        .attr('x', TEXT_PAD).attr('y', 14)
        .attr('fill', isProgram ? '#00965E' : '#616161')
        .attr('font-size', '10px').attr('font-weight', '600').attr('letter-spacing', '0.08em')
        .text(it.isCurrent ? `${kind} - YOU ARE HERE` : kind)

      // Title
      nodeG.append('text')
        .attr('x', TEXT_PAD).attr('y', 33)
        .attr('fill', '#242424')
        .attr('font-size', '14px')
        .attr('font-weight', it.isCurrent ? '600' : '400')
        .text(charClip(it.title, CARD_W - TEXT_PAD * 2))

      // Secondary line: child count (programs) or status (projects)
      const sec = isProgram
        ? (it.childCount ? childLabel(it.childCount) : '')
        : (it.status || '')
      nodeG.append('text')
        .attr('x', TEXT_PAD).attr('y', 56)
        .attr('fill', isProgram ? '#616161' : statusColor(it.status).fg)
        .attr('font-size', '12px')
        .text(sec)

      // Hover
      nodeG
        .on('mouseover', event => hover.show(event.clientX, event.clientY, it))
        .on('mousemove', event => hover.move(event.clientX, event.clientY))
        .on('mouseout', () => hover.hide())

      // Click
      nodeG.on('click', event => {
        event.stopPropagation()
        if (!it.isCurrent) onNodeClick(it)
      })

      // Collapse/expand toggle
      if (disp.toggle) {
        const toggleG = nodeG.append('g')
          .attr('transform', `translate(${CARD_W / 2 - 14},${CARD_H - 1})`)
          .style('cursor', 'pointer')
          .on('click', event => {
            event.stopPropagation()
            hover.hide()
            if (collapsed.has(it.id)) collapsed.delete(it.id)
            else collapsed.add(it.id)
            const saved = currentTransform
            render()
            if (zoomRef && svgRef) d3.select(svgRef).call(zoomRef.transform, saved)
          })
        toggleG.append('rect')
          .attr('width', 28).attr('height', 16).attr('rx', 8).attr('ry', 8)
          .attr('fill', '#ffffff').attr('stroke', '#ababab').attr('stroke-width', 1)
        toggleG.append('text')
          .attr('x', 14).attr('y', 11.5)
          .attr('text-anchor', 'middle')
          .attr('fill', '#616161').attr('font-size', '11px').attr('font-weight', '600')
          .text(disp.toggle.collapsed ? `+${disp.toggle.count}` : '-')
      }
    })

    // Setup zoom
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
    if (!svgRef || !zoomRef || !bounds) return
    const mountW = svgRef.clientWidth || mountEl.clientWidth || 800
    const mountH = parseInt(svgRef.getAttribute('height')) || 400
    const { x0, y0, x1, y1 } = bounds
    const bw = x1 - x0, bh = y1 - y0
    const pad = 40
    const k = Math.min(1, (mountW - pad * 2) / Math.max(1, bw), (mountH - pad * 2) / Math.max(1, bh))
    const tx = mountW / 2 - (x0 + bw / 2) * k
    const ty = pad - y0 * k
    const t = d3.zoomIdentity.translate(tx, ty).scale(k)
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
// Observable "zoomable circle packing" pattern adapted for SPARC app.
// Click a circle to zoom in; click the focused circle or a leaf to navigate.
// Background click zooms out to parent.
// ===========================================================================

export function renderBubbleViz(mountEl, treeData, onNodeClick) {
  const hover = createHoverCard()
  let svgRef = null

  function render() {
    while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)

    const mountW = mountEl.clientWidth || 800
    const mountH = Math.max(400, Math.min(mountW, 600))
    const W = mountW, H = mountH

    // d3.pack expects a hierarchy; leaves count as 1, containers get sum
    const root = d3.pack()
      .size([W, H])
      .padding(d => d.depth === 0 ? 12 : 4)(
        d3.hierarchy(treeData, d => d.children)
          .sum(() => 1)
          .sort((a, b) => b.value - a.value)
      )

    svgRef = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svgRef.setAttribute('width', '100%')
    svgRef.setAttribute('height', String(H))
    svgRef.setAttribute('viewBox', `0 0 ${W} ${H}`)
    svgRef.style.display = 'block'
    svgRef.style.fontFamily = "'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif"
    mountEl.appendChild(svgRef)

    const svg = d3.select(svgRef)

    let focus = root
    let view = [root.x, root.y, root.r * 2]

    const circleG = svg.append('g')
    const labelG = svg.append('g').style('pointer-events', 'none')

    // Circles
    const node = circleG.selectAll('circle')
      .data(root.descendants())
      .join('circle')
      .attr('fill', d => {
        if (d.data.isCurrent) return d.data.type === 'program' ? '#E6F4EE' : '#ffffff'
        if (!d.children) return d.data.type === 'program' ? '#E6F4EE' : '#f0f0f0'
        return d.data.type === 'program' ? '#d0ece0' : '#f5f5f5'
      })
      .attr('stroke', d => {
        if (d.data.isCurrent) return d.data.type === 'program' ? '#00965E' : '#333333'
        return d.data.type === 'program' ? '#8BC8AA' : '#d1d1d1'
      })
      .attr('stroke-width', d => d.data.isCurrent ? 2.5 : 1)
      .style('cursor', d => (d.parent === focus || d === focus) ? 'pointer' : 'default')
      .on('mouseover', (event, d) => {
        if (d.data && d.data.type) hover.show(event.clientX, event.clientY, d.data)
      })
      .on('mousemove', event => hover.move(event.clientX, event.clientY))
      .on('mouseout', () => hover.hide())
      .on('click', (event, d) => {
        event.stopPropagation()
        hover.hide()
        if (d === focus) {
          // Clicked focused circle: navigate if leaf, zoom out otherwise
          if (!d.data.isCurrent) onNodeClick(d.data)
          return
        }
        if (d.parent === focus) {
          if (!d.children) {
            // Leaf: navigate
            if (!d.data.isCurrent) onNodeClick(d.data)
          } else {
            // Container: zoom in
            zoom(d)
          }
        }
      })

    // Labels
    const label = labelG.selectAll('text')
      .data(root.descendants().filter(d => d.depth <= 2))
      .join('text')
      .attr('dy', '0.35em')
      .attr('text-anchor', 'middle')
      .attr('fill', d => d.data.type === 'program' ? '#00965E' : '#242424')
      .attr('font-size', d => Math.max(8, Math.min(14, d.r / 4)) + 'px')
      .attr('font-weight', d => d.data.isCurrent ? '600' : '400')

    function zoomTo(v) {
      const k = W / v[2]
      view = v
      node.attr('transform', d => `translate(${(d.x - v[0]) * k + W / 2},${(d.y - v[1]) * k + H / 2})`)
        .attr('r', d => d.r * k)
        .style('cursor', d => (d.parent === focus || d === focus) ? 'pointer' : 'default')
      label.attr('transform', d => `translate(${(d.x - v[0]) * k + W / 2},${(d.y - v[1]) * k + H / 2})`)
        .attr('font-size', d => Math.max(8, Math.min(14, d.r * k / 4)) + 'px')
        .style('display', d => {
          const r = d.r * k
          return (d.parent === focus || d === focus) && r > 16 ? 'inline' : 'none'
        })
      label.each(function(d) {
        const r = d.r * k
        const maxChars = Math.max(3, Math.floor(r / 5))
        const title = d.data.title || ''
        d3.select(this).text(title.length > maxChars ? title.slice(0, maxChars - 2) + '..' : title)
      })
    }

    function zoom(d) {
      focus = d
      const transition = svg.transition().duration(600).ease(d3.easeCubicOut)
        .tween('zoom', () => {
          const i = d3.interpolateZoom(view, [focus.x, focus.y, focus.r * 2])
          return t => zoomTo(i(t))
        })
    }

    // Background click: zoom out to parent
    svg.on('click', () => {
      hover.hide()
      if (focus.parent) zoom(focus.parent)
    })

    // Hint text at bottom
    const hint = svg.append('text')
      .attr('x', W / 2).attr('y', H - 8)
      .attr('text-anchor', 'middle')
      .attr('fill', '#8a8a8a').attr('font-size', '11px')
      .text('Click a circle to zoom in - Click background to zoom out')

    zoomTo([root.x, root.y, root.r * 2])
  }

  render()

  return {
    cleanup() {
      hover.remove()
      while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)
    },
    fitToView() {}  // bubble auto-fits on render
  }
}

// ===========================================================================
// INDENTED TREE (Indented view — variant 4)
// Pre-order rows, one per item, indented per level. Columns: Status, Owner,
// Expected end. Wheel scrolls the mount container natively (no d3.zoom).
// ===========================================================================

const INDENT_ROW_H = 32
const INDENT_ROW_GAP = 4
const INDENT_PER_LEVEL = 24
const INDENT_TOGGLE_X = 10
const INDENT_CHIP_X = 32
const INDENT_TITLE_X = 48
const INDENT_MIN_TITLE_W = 200
const INDENT_COLS = [
  { key: 'status', label: 'Status', w: 130 },
  { key: 'person', label: 'Owner', w: 150 },
  { key: 'end',    label: 'Expected End', w: 110 }
]
const INDENT_COLS_W = INDENT_COLS.reduce((s, c) => s + c.w, 0)

export function renderIndentedTree(mountEl, treeData, onNodeClick) {
  const collapsed = new Set()
  const hover = createHoverCard()

  function render() {
    while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)

    const mountW = mountEl.clientWidth || 800
    const treeAreaW = Math.max(INDENT_MIN_TITLE_W, mountW - INDENT_COLS_W - 32)
    const totalW = treeAreaW + INDENT_COLS_W

    // Flatten visible hierarchy in pre-order
    const rows = []
    function walk(node, depth) {
      rows.push({ node, depth })
      if (!collapsed.has(node.id) && node.children.length) {
        node.children.forEach(c => walk(c, depth + 1))
      }
    }
    walk(treeData, 0)

    const headerH = INDENT_ROW_H + INDENT_ROW_GAP
    const contentH = rows.length * (INDENT_ROW_H + INDENT_ROW_GAP)
    const svgH = headerH + contentH + 16

    const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svgEl.setAttribute('width', String(totalW))
    svgEl.setAttribute('height', String(svgH))
    svgEl.style.display = 'block'
    svgEl.style.fontFamily = "'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif"
    mountEl.appendChild(svgEl)

    const svg = d3.select(svgEl)

    // Column header row
    const hdrG = svg.append('g')
    hdrG.append('rect')
      .attr('width', totalW).attr('height', INDENT_ROW_H)
      .attr('fill', '#fafafa').attr('stroke', '#e0e0e0').attr('stroke-width', 1)
    hdrG.append('text')
      .attr('x', INDENT_TITLE_X).attr('y', INDENT_ROW_H / 2 + 4)
      .attr('fill', '#8a8a8a').attr('font-size', '10px').attr('font-weight', '600')
      .attr('letter-spacing', '0.08em')
      .text('NAME')
    let hdrX = treeAreaW
    INDENT_COLS.forEach(col => {
      hdrG.append('text')
        .attr('x', hdrX + 8).attr('y', INDENT_ROW_H / 2 + 4)
        .attr('fill', '#8a8a8a').attr('font-size', '10px').attr('font-weight', '600')
        .attr('letter-spacing', '0.08em')
        .text(col.label.toUpperCase())
      hdrX += col.w
    })

    // Data rows
    rows.forEach(({ node: it, depth }, rowIndex) => {
      const y = headerH + rowIndex * (INDENT_ROW_H + INDENT_ROW_GAP)
      const indentX = depth * INDENT_PER_LEVEL
      const isProgram = it.type === 'program'
      const hasKids = it.children.length > 0
      const isCollapsed = collapsed.has(it.id)

      const rowG = svg.append('g').attr('transform', `translate(0,${y})`)

      // Row background
      rowG.append('rect')
        .attr('width', totalW).attr('height', INDENT_ROW_H)
        .attr('fill', it.isCurrent ? (isProgram ? '#E6F4EE' : '#f8f8f8') : 'transparent')
        .attr('stroke', it.isCurrent ? (isProgram ? '#8BC8AA' : '#c0c0c0') : 'none')
        .attr('stroke-width', it.isCurrent ? 1.5 : 0)
        .attr('rx', 3)

      // Hover overlay (invisible but captures events)
      rowG.append('rect')
        .attr('width', totalW).attr('height', INDENT_ROW_H)
        .attr('fill', 'transparent')
        .attr('rx', 3)
        .style('cursor', it.isCurrent ? 'default' : 'pointer')
        .on('mouseover', event => hover.show(event.clientX, event.clientY, it))
        .on('mousemove', event => hover.move(event.clientX, event.clientY))
        .on('mouseout', () => hover.hide())
        .on('click', event => {
          event.stopPropagation()
          if (!it.isCurrent) onNodeClick(it)
        })

      const mid = INDENT_ROW_H / 2

      // Collapse/expand toggle
      if (hasKids) {
        const toggleG = rowG.append('g')
          .attr('transform', `translate(${indentX + INDENT_TOGGLE_X - 6},${mid - 6})`)
          .style('cursor', 'pointer')
          .on('click', event => {
            event.stopPropagation()
            hover.hide()
            if (collapsed.has(it.id)) collapsed.delete(it.id)
            else collapsed.add(it.id)
            render()
          })
        toggleG.append('rect')
          .attr('width', 12).attr('height', 12).attr('rx', 2).attr('ry', 2)
          .attr('fill', '#ffffff').attr('stroke', '#ababab').attr('stroke-width', 1)
        toggleG.append('text')
          .attr('x', 6).attr('y', 9.5)
          .attr('text-anchor', 'middle')
          .attr('fill', '#616161').attr('font-size', '10px').attr('font-weight', '600')
          .text(isCollapsed ? '+' : '-')
      }

      // Type chip (small square, program=green, project=white)
      rowG.append('rect')
        .attr('x', indentX + INDENT_CHIP_X - 5)
        .attr('y', mid - 5)
        .attr('width', 10).attr('height', 10).attr('rx', 2).attr('ry', 2)
        .attr('fill', isProgram ? '#E6F4EE' : '#ffffff')
        .attr('stroke', isProgram ? '#00965E' : '#ababab')
        .attr('stroke-width', 1.5)

      // Title
      const maxTitleW = treeAreaW - indentX - INDENT_TITLE_X - 12
      rowG.append('text')
        .attr('x', indentX + INDENT_TITLE_X)
        .attr('y', mid + 4.5)
        .attr('fill', '#242424')
        .attr('font-size', '13px')
        .attr('font-weight', it.isCurrent ? '600' : '400')
        .text(charClip(it.title, maxTitleW))

      // Separator before columns
      rowG.append('line')
        .attr('x1', treeAreaW).attr('y1', 0)
        .attr('x2', treeAreaW).attr('y2', INDENT_ROW_H)
        .attr('stroke', '#e0e0e0').attr('stroke-width', 1)

      // Columns
      let colX = treeAreaW
      INDENT_COLS.forEach(col => {
        let val = ''
        let fill = '#616161'
        if (col.key === 'status') {
          val = isProgram ? childLabel(it.childCount) : (it.status || '')
          fill = isProgram ? '#616161' : statusColor(it.status).fg
        } else if (col.key === 'person') {
          val = it.meta.person || ''
        } else if (col.key === 'end') {
          val = it.meta.end || ''
        }
        rowG.append('text')
          .attr('x', colX + 8).attr('y', mid + 4.5)
          .attr('fill', fill).attr('font-size', '12px')
          .text(charClip(val, col.w - 16))
        colX += col.w
      })
    })
  }

  // Mount container scrolls vertically; no d3.zoom needed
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

// ===========================================================================
// BASELINE TREE (kept for compatibility — use renderCompactOrgChart for Tree)
// Orthogonal connectors, 240px nodes, horizontal scroll.
// ===========================================================================

export function renderTreeViz(mountEl, treeData, onNodeClick) {
  while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)

  const nodeWidth = 240
  const nodeHeight = 72
  const verticalStub = 28
  const levelGap = nodeHeight + verticalStub * 2 + 16

  const hierarchy = d3.hierarchy(treeData)
  const treeLayout = d3.tree().nodeSize([nodeWidth + 24, levelGap])
  treeLayout(hierarchy)

  let minX = Infinity, maxX = -Infinity
  hierarchy.each(n => {
    if (n.x < minX) minX = n.x
    if (n.x > maxX) maxX = n.x
  })

  const padding = 48
  const svgWidth = maxX - minX + nodeWidth + padding * 2
  const svgHeight = (hierarchy.height + 1) * levelGap + 60
  const offsetX = -minX + nodeWidth / 2 + padding

  const svg = d3.select(mountEl)
    .append('svg')
    .attr('width', svgWidth)
    .attr('height', svgHeight)
    .style('display', 'block')
    .style('overflow', 'visible')
    .style('font-family', "'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif")

  const g = svg.append('g').attr('transform', `translate(${offsetX}, 30)`)

  hierarchy.links().forEach(link => {
    const parentX = link.source.x, parentY = link.source.y
    const childX = link.target.x, childY = link.target.y
    const parentBottom = parentY + nodeHeight / 2
    const childTop = childY - nodeHeight / 2
    const spineY = parentBottom + verticalStub
    const isCurrentChild = link.target.data.isCurrent
    const connectorColor = isCurrentChild
      ? (link.target.data.type === 'program' ? '#00965E' : '#333333')
      : '#d1d1d1'

    g.append('line').attr('x1', parentX).attr('y1', parentBottom)
      .attr('x2', parentX).attr('y2', spineY).attr('stroke', '#d1d1d1').attr('stroke-width', 1)
    const spineLeft = Math.min(parentX, childX), spineRight = Math.max(parentX, childX)
    if (spineLeft < spineRight) {
      g.append('line').attr('x1', spineLeft).attr('y1', spineY)
        .attr('x2', spineRight).attr('y2', spineY).attr('stroke', '#d1d1d1').attr('stroke-width', 1)
    }
    g.append('line').attr('x1', childX).attr('y1', spineY)
      .attr('x2', childX).attr('y2', childTop).attr('stroke', connectorColor).attr('stroke-width', 1)
  })

  const PADDING_X = 10
  const nodeG = g.selectAll('.app-tree-node')
    .data(hierarchy.descendants())
    .join('g')
    .attr('class', 'app-tree-node')
    .attr('transform', d => `translate(${d.x - nodeWidth / 2}, ${d.y - nodeHeight / 2})`)
    .style('cursor', d => d.data.isCurrent ? 'default' : 'pointer')
    .on('click', (event, d) => { if (!d.data.isCurrent) onNodeClick(d.data) })

  nodeG.append('rect')
    .attr('width', nodeWidth).attr('height', nodeHeight).attr('rx', 4).attr('ry', 4)
    .attr('fill', d => d.data.type === 'program' ? '#E6F4EE' : '#ffffff')
    .attr('stroke', d => {
      if (d.data.type === 'program') return d.data.isCurrent ? '#00965E' : '#8BC8AA'
      return d.data.isCurrent ? '#333333' : '#d1d1d1'
    })
    .attr('stroke-width', d => d.data.isCurrent ? 2.5 : 1.5)

  nodeG.filter(d => d.data.isCurrent).append('rect')
    .attr('width', nodeWidth + 6).attr('height', nodeHeight + 6).attr('x', -3).attr('y', -3)
    .attr('rx', 6).attr('ry', 6).attr('fill', 'none')
    .attr('stroke', d => d.data.type === 'program' ? '#8BC8AA' : '#c0c0c0')
    .attr('stroke-width', 3)

  nodeG.append('text').attr('x', PADDING_X).attr('y', 14)
    .attr('fill', d => d.data.type === 'program' ? '#00965E' : '#616161')
    .attr('font-size', '10px').attr('font-weight', '600').attr('letter-spacing', '0.08em')
    .each(function(d) {
      const el = d3.select(this)
      const kind = d.data.type === 'program' ? 'PROGRAM' : 'PROJECT'
      const label = d.data.isCurrent ? `${kind} - YOU ARE HERE` : kind
      el.append('title').text(label)
      el.append('tspan').attr('x', PADDING_X).attr('dy', 0).text(label)
    })

  nodeG.append('text').attr('x', PADDING_X).attr('y', 33)
    .attr('fill', '#242424').attr('font-size', '14px')
    .attr('font-weight', d => d.data.isCurrent ? '600' : '400')
    .each(function(d) {
      const el = d3.select(this)
      const fullTitle = d.data.title || ''
      const maxWidth = nodeWidth - PADDING_X * 2
      el.append('title').text(fullTitle)
      const tspan = el.append('tspan').attr('x', PADDING_X).attr('dy', 0).text(fullTitle)
      const tspanNode = tspan.node()
      if (tspanNode) {
        let text = fullTitle
        while (text.length > 1 && tspanNode.getComputedTextLength() > maxWidth) {
          text = text.slice(0, -1)
          tspanNode.textContent = text + '...'
        }
      }
    })

  nodeG.append('text').attr('x', PADDING_X).attr('y', 56)
    .attr('font-size', '12px').attr('font-weight', '400')
    .each(function(d) {
      const el = d3.select(this)
      if (d.data.type === 'program') {
        const count = d.data.childCount || (d.children ? d.children.length : 0)
        el.attr('fill', '#616161')
        el.append('tspan').attr('x', PADDING_X).attr('dy', 0).text(childLabel(count))
      } else {
        const sc = statusColor(d.data.status)
        el.attr('fill', sc.fg)
        el.append('tspan').attr('x', PADDING_X).attr('dy', 0).text(d.data.status || '')
      }
    })

  return function cleanup() {
    while (mountEl.firstChild) mountEl.removeChild(mountEl.firstChild)
  }
}
