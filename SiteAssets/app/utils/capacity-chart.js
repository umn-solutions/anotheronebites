/**
 * capacity-chart.js -- Demand vs Capacity bar+line chart using D3.
 *
 * Usage:
 *   const chart = createDemandChart({ unit: 'fte', ariaLabel: 'Team capacity' })
 *   container.children = [chart.view]
 *   chart.onActivate()   // call when the host view becomes visible
 *   chart.update(data)   // call after calcCapacity; also triggers a draw
 *   chart.destroy()      // call when removing; disconnects ResizeObserver
 *
 * data shape (from calcCapacity / team.buckets):
 *   {
 *     buckets: [{ label: string, sublabel: string }],
 *     points:  [{ committed: number, planned: number, capacity: number, overCount: number }]
 *   }
 *
 * unit: 'fte' (default) or 'percent' (profile page -- capacity line always at 100%).
 *
 * Re-draws on:
 *   - update(data) call
 *   - ResizeObserver width change
 *   - onActivate() (SPARC re-creates DOM when a View is re-shown)
 *
 * Colour sources: CSS custom properties via --app-chart-* tokens in capacity.css.
 * SVG presentation attributes cannot read var(); colours are read from computed
 * styles on a sentinel element rendered inside the mount.
 */

import { d3 } from '../libs/nofbiz/nofbiz.analytics.js'
import { Container } from '../libs/nofbiz/nofbiz.base.js'

const MARGIN = { top: 16, right: 24, bottom: 40, left: 44 }
const BAR_CORNER_RADIUS = 4
const LINE_WIDTH = 2
const SEGMENT_GAP = 2  // px gap between committed and planned segments
const MAX_BAR_WIDTH = 28  // thin marks: bars stay slim even when few buckets leave wide bands
const HATCH_ID_PREFIX = 'cap-hatch-'  // unique SVG pattern id prefix

let _hatchCounter = 0

// ---------------------------------------------------------------------------
// Colour helpers: read CSS custom properties from the mount element so that
// chart tokens in capacity.css are the single source of truth.
// ---------------------------------------------------------------------------

function readCSSVar(el, name) {
  return getComputedStyle(el).getPropertyValue(name).trim() || '#00965d'
}

function readColors(mountEl) {
  return {
    committed: readCSSVar(mountEl, '--app-chart-committed'),
    planned:   readCSSVar(mountEl, '--app-chart-planned'),
    capacity:  readCSSVar(mountEl, '--app-chart-capacity'),
    grid:      readCSSVar(mountEl, '--app-chart-grid'),
    axis:      readCSSVar(mountEl, '--color-fg-tertiary'),
  }
}

// ---------------------------------------------------------------------------
// createDemandChart
// ---------------------------------------------------------------------------

/**
 * @param {object} opts
 * @param {'fte'|'percent'} [opts.unit='fte']
 * @param {string} [opts.ariaLabel='Demand vs capacity chart']
 * @returns {{ view: Container, update(data: object): void, onActivate(): void, destroy(): void }}
 */
export function createDemandChart({ unit = 'fte', ariaLabel = 'Demand vs capacity chart' } = {}) {
  const hatchId = HATCH_ID_PREFIX + (++_hatchCounter)

  // The SPARC Container holds the chart mount div + tooltip div
  const mountDiv = new Container([], { class: 'app-cap-chart-mount', 'aria-label': ariaLabel })

  let _data = null
  let _observer = null
  let _mountEl = null

  // ---- Tooltip element ----
  // Not a SPARC component: positioned absolutely inside the mount.
  // Created lazily once the mount is in the DOM.
  let _tooltipEl = null

  function ensureTooltip(containerEl) {
    if (!_tooltipEl) {
      _tooltipEl = document.createElement('div')
      _tooltipEl.className = 'app-cap-chart-tooltip'
      containerEl.appendChild(_tooltipEl)
    }
    return _tooltipEl
  }

  function hideTooltip() {
    if (_tooltipEl) _tooltipEl.classList.remove('is-visible')
  }

  function showTooltip(containerEl, x, y, html) {
    const tip = ensureTooltip(containerEl)
    tip.innerHTML = html
    tip.classList.add('is-visible')
    // Position: keep inside mount bounds
    const mw = containerEl.offsetWidth
    const tw = tip.offsetWidth || 160
    const left = Math.min(x + 12, mw - tw - 8)
    tip.style.left = Math.max(4, left) + 'px'
    tip.style.top = (y - 8) + 'px'
  }

  // ---- Draw ----

  function draw() {
    const el = mountDiv.instance && mountDiv.instance[0]
    if (!el || !_data) return

    const totalWidth = el.offsetWidth
    if (!totalWidth) return

    _mountEl = el
    const colors = readColors(el)

    // Clear previous SVG (keep tooltip element)
    const existing = el.querySelector('svg')
    if (existing) existing.remove()

    const { buckets, points } = _data
    if (!buckets || !points || buckets.length === 0) return

    const totalHeight = 300
    const W = totalWidth - MARGIN.left - MARGIN.right
    const H = totalHeight - MARGIN.top - MARGIN.bottom

    // ---- Scales ----

    const labels = buckets.map(b => b.label)
    const xScale = d3.scaleBand().domain(labels).range([0, W]).padding(0.25)

    const maxY = unit === 'percent'
      ? Math.max(1, ...points.map(p => p.committed + p.planned)) * 100
      : Math.max(1, ...points.map(p => Math.max(p.committed + p.planned, p.capacity))) * 1.1
    const yScale = d3.scaleLinear().domain([0, maxY]).range([H, 0]).nice()

    function toY(fte) {
      return unit === 'percent' ? fte * 100 : fte
    }

    // ---- SVG ----

    const svg = d3.select(el).append('svg')
      .attr('width', totalWidth)
      .attr('height', totalHeight)
      .attr('role', 'img')
      .attr('aria-label', ariaLabel)

    // Define hatch pattern for planned bars
    const defs = svg.append('defs')
    const pattern = defs.append('pattern')
      .attr('id', hatchId)
      .attr('patternUnits', 'userSpaceOnUse')
      .attr('width', 6)
      .attr('height', 6)
      .attr('patternTransform', 'rotate(45)')

    pattern.append('rect')
      .attr('width', 6)
      .attr('height', 6)
      .attr('fill', colors.planned)

    pattern.append('line')
      .attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 6)
      .attr('stroke', colors.committed)
      .attr('stroke-width', 1)

    const g = svg.append('g')
      .attr('transform', `translate(${MARGIN.left},${MARGIN.top})`)

    // ---- Grid lines (recessive) ----

    const yTicks = yScale.ticks(5)
    g.append('g').attr('class', 'grid')
      .selectAll('line')
      .data(yTicks)
      .join('line')
      .attr('x1', 0).attr('x2', W)
      .attr('y1', d => yScale(d))
      .attr('y2', d => yScale(d))
      .attr('stroke', colors.grid)
      .attr('stroke-width', 1)

    // ---- X axis ----

    const xAxis = g.append('g')
      .attr('transform', `translate(0,${H})`)

    xAxis.append('line')
      .attr('x1', 0).attr('x2', W)
      .attr('stroke', colors.grid)
      .attr('stroke-width', 1)

    // Thin ticks when band is narrower than a typical label (~55px); always >= 1.
    const bandW = xScale.bandwidth()
    const tickStep = Math.max(1, Math.ceil(55 / (bandW || 1)))

    xAxis.selectAll('text')
      .data(labels)
      .join('text')
      .attr('x', d => xScale(d) + xScale.bandwidth() / 2)
      .attr('y', 14)
      .attr('text-anchor', 'middle')
      .attr('fill', colors.axis)
      .style('font-size', '11px')
      .text((d, i) => {
        // Skip non-step labels to avoid overlap (tooltips still work via hit targets).
        if (i % tickStep !== 0) return ''
        const bucket = buckets[i]
        if (!bucket) return d
        // Show year on first tick and whenever the year changes vs the previous visible tick.
        const thisYear = bucket.start.slice(0, 4)
        const prevIdx = i - tickStep
        const prevYear = prevIdx >= 0 && buckets[prevIdx] ? buckets[prevIdx].start.slice(0, 4) : null
        const showYear = i === 0 || thisYear !== prevYear
        if (bucket.sublabel) {
          // Week mode: label is "1-7 Nov", sublabel is a year string.
          return showYear ? bucket.label + ' \'' + bucket.sublabel.slice(2) : bucket.label
        }
        // Month mode: label is "Nov 2026".
        if (showYear) return bucket.label          // "Nov 2026"
        return bucket.label.split(' ')[0]          // "Nov"
      })

    // ---- Y axis ----

    const yAxisLeft = d3.axisLeft(yScale)
      .ticks(5)
      .tickSize(0)
      .tickFormat(d => unit === 'percent' ? d + '%' : d.toFixed(1))

    const yAxisG = g.append('g').call(yAxisLeft)
    yAxisG.select('.domain').remove()
    yAxisG.selectAll('text')
      .attr('fill', colors.axis)
      .style('font-size', '11px')
      .attr('dx', '-4')

    // ---- Stacked bars (committed + planned) ----
    // We iterate over each bucket and draw two rects per bucket.
    // bandW is already defined above (used for tick thinning).

    points.forEach((pt, i) => {
      const label = labels[i]
      const x = xScale(label)
      if (x === undefined) return
      // Visible bar: centred in its band, capped width. The hover target below keeps the full band.
      const barW = Math.min(bandW, MAX_BAR_WIDTH)
      const barX = x + (bandW - barW) / 2

      // committed rect (bottom)
      const committedH = Math.max(0, H - yScale(toY(pt.committed)))
      const plannedH = Math.max(0, H - yScale(toY(pt.planned)))

      if (committedH > 0) {
        const ry = Math.min(BAR_CORNER_RADIUS, committedH / 2)
        g.append('rect')
          .attr('x', barX)
          .attr('y', yScale(toY(pt.committed)))
          .attr('width', barW)
          .attr('height', committedH)
          .attr('fill', colors.committed)
          .attr('rx', plannedH > 0 ? 0 : ry)
          .attr('ry', plannedH > 0 ? 0 : ry)
      }

      // planned rect (top, with hatch, 2px gap above committed)
      if (plannedH > 0) {
        const totalBarH = committedH + plannedH
        const topY = H - totalBarH - (committedH > 0 ? SEGMENT_GAP : 0)
        const actualH = Math.max(0, plannedH - (committedH > 0 ? SEGMENT_GAP : 0))
        if (actualH > 0) {
          const ry2 = Math.min(BAR_CORNER_RADIUS, actualH / 2)
          g.append('rect')
            .attr('x', barX)
            .attr('y', topY)
            .attr('width', barW)
            .attr('height', actualH)
            .attr('fill', `url(#${hatchId})`)
            .attr('rx', ry2)
            .attr('ry', ry2)
        }
      }

      // Hit target for tooltip
      g.append('rect')
        .attr('x', x)
        .attr('y', 0)
        .attr('width', bandW)
        .attr('height', H)
        .attr('fill', 'transparent')
        .attr('cursor', 'crosshair')
        .on('mouseenter', function(event) {
          const totalFte = pt.committed + pt.planned
          const utilPct = pt.capacity > 0 ? Math.round((totalFte / pt.capacity) * 100) : 0
          const html = `
            <div class="app-cap-tooltip-label">${label}</div>
            <div class="app-cap-tooltip-row"><span>Committed</span><span>${(pt.committed).toFixed(2)} FTE</span></div>
            <div class="app-cap-tooltip-row"><span>Planned</span><span>${(pt.planned).toFixed(2)} FTE</span></div>
            <div class="app-cap-tooltip-row"><span>Capacity</span><span>${(pt.capacity).toFixed(1)} FTE</span></div>
            <div class="app-cap-tooltip-row"><span>Utilisation</span><span>${utilPct}%</span></div>
            ${pt.overCount > 0
              ? `<div class="app-cap-tooltip-row app-cap-tooltip-row--over"><span>Over allocated</span><span>${pt.overCount} ${pt.overCount === 1 ? 'person' : 'people'}</span></div>`
              : ''}
          `
          const [mx, my] = d3.pointer(event, el)
          showTooltip(el, mx, my, html)
        })
        .on('mouseleave', hideTooltip)
    })

    // ---- Capacity step line ----
    // The line goes across all buckets at the capacity value.
    // d3.curveStepAfter: extends the last step to the end of the last band.

    const lineData = points.map((pt, i) => ({
      x: xScale(labels[i]) + xScale.bandwidth() / 2,
      y: yScale(toY(unit === 'percent' ? 1 : pt.capacity))
    }))

    if (lineData.length > 0) {
      // Extend the line to the full width of the last bar
      const lastLabel = labels[labels.length - 1]
      const extLineData = [
        ...points.map((pt, i) => ({
          xVal: xScale(labels[i]),
          y: yScale(toY(unit === 'percent' ? 1 : pt.capacity)),
        })),
        {
          xVal: xScale(lastLabel) + xScale.bandwidth(),
          y: lineData[lineData.length - 1].y,
        },
      ]

      const lineGen = d3.line()
        .x(d => d.xVal)
        .y(d => d.y)
        .curve(d3.curveStepAfter)

      g.append('path')
        .datum(extLineData)
        .attr('fill', 'none')
        .attr('stroke', colors.capacity)
        .attr('stroke-width', LINE_WIDTH)
        .attr('stroke-dasharray', '4 3')
        .attr('d', lineGen)
        .attr('aria-label', 'Capacity line')
    }
  }

  // ---- Poll for mount readiness ----

  function tryDraw(remaining = 20) {
    const el = mountDiv.instance && mountDiv.instance[0]
    if (el && el.offsetWidth) {
      // Self-clean: if the element has been removed from the DOM, stop polling.
      if (!el.isConnected) return
      _mountEl = el
      draw()
      // Set up ResizeObserver after first successful draw.
      if (!_observer) {
        _observer = new ResizeObserver(() => {
          // Disconnect when the mount element leaves the document (e.g. route removal).
          if (!_mountEl || !_mountEl.isConnected) {
            if (_observer) { _observer.disconnect(); _observer = null }
            _mountEl = null
            return
          }
          draw()
        })
        _observer.observe(el)
      }
      return
    }
    if (remaining > 0) setTimeout(() => tryDraw(remaining - 1), 60)
  }

  return {
    /** The SPARC Container to place inside a View. */
    view: mountDiv,

    /**
     * Feed new data and redraw.
     * @param {{ buckets: Array, points: Array }} data
     */
    update(data) {
      _data = data
      tryDraw()
    },

    /**
     * Call when the host View becomes visible (SPARC may have re-created the DOM).
     * Re-polls for the mount element and redraws if data is available.
     */
    onActivate() {
      // Reset cached element -- SPARC may have remounted the Container
      _mountEl = null
      if (_data) tryDraw()
    },

    /** Disconnect ResizeObserver and clean up. */
    destroy() {
      if (_observer) {
        _observer.disconnect()
        _observer = null
      }
      _tooltipEl = null
      _mountEl = null
    },
  }
}
