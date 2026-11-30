/**
 * Project detail -- Capacity tab.
 *
 * Visible to every project viewer. Edit actions (Edit allocation, Add my
 * allocation, Add person) are gated by canEditAllocation + isClosed guard:
 *   - Open project: self + admins may edit their own rows.
 *   - Closed project: admins only.
 *
 * Returns a View so the TabGroup entry uses `view: capacityTab`.
 *
 * @param {object} opts
 * @param {object}            opts.project          project record from ListApi
 * @param {object}            opts.siteApi          SiteApi instance
 * @param {string}            opts.uuid             project UUID
 * @param {object[]}          opts.allocations      this project's raw allocation rows from ListApi
 * @param {string}            opts.userEmail        current user email
 * @param {string}            opts.userDisplayName  current user display name
 * @param {'ADMIN'|'USER'|null} opts.siteAccessLevel
 * @param {object[]}          opts.scopeItems       from loadScopes()
 * @param {string[]}          [opts.statusOptions]  from defs.get('ProjectStatuses') -- not used
 *                                                   directly in this tab; accepted for forward compat
 * @returns {View}
 */

import {
  View, Container, Text, Button, FormField, ComboBox, Toast,
} from '../../../libs/nofbiz/nofbiz.base.js'
import {
  LIST_ALLOCATIONS, LIST_PROJECTS,
  CAPACITY_DEFAULT_STATUSES, CAPACITY_PLANNED_STATUSES, isProjectClosed,
} from '../../../utils/constants.js'
import {
  normalizeAllocation, formatPercent, formatFte, formatPeriodRange, formatDateShort,
} from '../../../utils/allocations.js'
import {
  getProjectWindow, getAllocationWindow, calcCapacity,
  buildBuckets, defaultGranularity, isOverAllocated, getRangePreset,
} from '../../../utils/capacity-calc.js'
import { buildKpiTiles, buildLoadMatrix } from '../../../utils/capacity-views.js'
import { createAllocationEditor } from '../../../utils/allocation-editor.js'
import { canEditAllocation } from '../../../utils/access-control.js'
import { getProjectInvolvement } from '../../../utils/involvement.js'
import { initials } from '../../../utils/display-helpers.js'
import { getP4PMemberOptions } from '../../../utils/scopes.js'

// ---------------------------------------------------------------------------
// createCapacityTab
// ---------------------------------------------------------------------------

export function createCapacityTab({
  project,
  siteApi,
  uuid,
  allocations,
  userEmail,
  userDisplayName,
  siteAccessLevel,
  scopeItems,
  statusOptions = [], // eslint-disable-line no-unused-vars -- accepted for API compat
}) {
  const today = new Date().toISOString().split('T')[0]
  const isClosed = isProjectClosed(project)

  // Can a given person's allocation be edited right now?
  function canEditPerson(personEmail) {
    if (isClosed) return siteAccessLevel === 'ADMIN'
    return canEditAllocation(personEmail, userEmail, siteAccessLevel)
  }

  // ---- Allocation editor (created once; dialog included in the View) ----
  const editor = createAllocationEditor({ siteApi })

  // ---- Internal state ----
  let projectAllocs = [] // normalized, refreshed on each renderAll()
  let overallLoadContainers = new Map() // email -> Container, rebuilt per render
  let loadGeneration = 0 // stale-load guard

  // ---- Helpers ----

  /**
   * Sum the FTE contribution of a person's allocation periods active on `today`.
   * Uses getAllocationWindow to intersect with the project window.
   */
  function getTodayFteForPeriods(periods) {
    let total = 0
    for (const period of periods) {
      const win = getAllocationWindow(period, project, today)
      if (!win) continue
      const inRange =
        (win.start === null || win.start <= today) &&
        (win.end === null || win.end >= today)
      if (inRange) total += period.fte
    }
    return total
  }

  /**
   * Build the team map: union of role-holders + anyone with an allocation row.
   * Key: lowercase email.
   * Value: { email, displayName, roles: Set<string>, periods: [] }
   */
  function buildTeamMap(allocs) {
    const map = new Map()

    function upsert(emailRaw, displayName) {
      const e = (emailRaw || '').trim().toLowerCase()
      if (!e) return
      if (!map.has(e)) map.set(e, { email: e, displayName: displayName || e, roles: new Set(), periods: [] })
      // Prefer a non-email display name
      const existing = map.get(e)
      if (displayName && displayName !== e && existing.displayName === e) {
        existing.displayName = displayName
      }
    }

    // Role-holders from project fields
    if (project.ProjectManagerEmail) {
      upsert(project.ProjectManagerEmail, project.ProjectManager?.displayName || project.ProjectManagerEmail)
    }
    if (project.P4PPMEmail) {
      upsert(project.P4PPMEmail, project.P4PPM?.displayName || project.P4PPMEmail)
    }
    const pmMemberEmails = (project.PMMembersEmail || '').split(';').map(s => s.trim()).filter(Boolean)
    const memberIdentities = Array.isArray(project.PMMembers) ? project.PMMembers : []
    for (const e of pmMemberEmails) {
      const id = memberIdentities.find(m => m?.email?.toLowerCase() === e.toLowerCase())
      upsert(e, id?.displayName || e)
    }

    // Anyone with allocation rows (orphan fix -- CAP-1 root cause)
    for (const alloc of allocs) {
      if (alloc.email) upsert(alloc.email, alloc.displayName)
    }

    // Group periods by email
    const periodsByEmail = new Map()
    for (const alloc of allocs) {
      if (!alloc.email) continue
      if (!periodsByEmail.has(alloc.email)) periodsByEmail.set(alloc.email, [])
      periodsByEmail.get(alloc.email).push(alloc)
    }

    // Attach periods and derive role labels
    for (const [email, person] of map) {
      person.periods = periodsByEmail.get(email) || []
      const roles = getProjectInvolvement(project, email)
      for (const r of ['Project Manager', 'P4P PM', 'PM Member']) {
        if (roles.includes(r)) person.roles.add(r)
      }
      // Orphan: has alloc rows but no recognized role
      if (person.roles.size === 0 && person.periods.length > 0) {
        person.roles.add('Allocated')
      }
    }

    return map
  }

  /**
   * Determine the [from, to] window for the allocation map.
   * When the project window is open, falls back to the earliest alloc start
   * or today, then caps at 12 months.
   */
  function getMapWindow(allocs) {
    const projWin = getProjectWindow(project, today)
    let from = projWin.start
    let to = projWin.end

    if (!from) {
      const starts = allocs.map(a => a.startDate).filter(Boolean).sort()
      from = starts[0] || today
    }
    if (!to) {
      const d = new Date(from + 'T00:00:00Z')
      d.setUTCMonth(d.getUTCMonth() + 12)
      to = d.toISOString().slice(0, 10)
    }

    return { from, to }
  }

  /**
   * Run calcCapacity for this project only over the map window.
   * Returns { capResult, buckets } or null when the team is empty or
   * the window produces no buckets.
   */
  function computeProjectCapResult(teamMap, allocs) {
    if (teamMap.size === 0) return null
    const { from, to } = getMapWindow(allocs)
    const gran = defaultGranularity(from, to)
    const buckets = buildBuckets(from, to, gran)
    if (buckets.length === 0) return null

    const projectsByUUID = new Map([[project.UUID, project]])
    const people = [...teamMap.values()].map(p => ({
      email: p.email, displayName: p.displayName, isP4P: false,
    }))

    const capResult = calcCapacity({
      people,
      allocations: allocs,
      projectsByUUID,
      today,
      buckets,
      statuses: [project.Status],
      plannedStatuses: CAPACITY_PLANNED_STATUSES,
    })

    return { capResult, buckets }
  }

  // ---- Static outer containers (children replaced on each renderAll) ----
  const kpiContainer = new Container([], { class: 'app-proj-cap__section' })
  const teamContainer = new Container([], { class: 'app-proj-cap__section' })
  const mapContainer = new Container([], { class: 'app-proj-cap__section' })
  // Actions container inside the Team heading row; populated by renderAddSections
  const addActionsContainer = new Container([], { class: 'app-proj-cap__team-actions' })

  // ---- KPI tiles ----
  function renderKpi(teamMap, computed) {
    const projWin = getProjectWindow(project, today)
    const startStr = projWin.start ? formatDateShort(projWin.start) : 'open'
    const endStr = projWin.end ? formatDateShort(projWin.end) : 'open'
    const windowStr = `${startStr} - ${endStr}`

    const teamFteToday = [...teamMap.values()].reduce(
      (sum, p) => sum + getTodayFteForPeriods(p.periods), 0
    )

    const peakFte = computed && computed.capResult.team.buckets.length > 0
      ? Math.max(...computed.capResult.team.buckets.map(b => b.avg))
      : 0

    kpiContainer.children = [
      buildKpiTiles([
        { label: 'Project window', value: windowStr },
        { label: 'Team today', value: formatFte(teamFteToday) },
        { label: 'People', value: String(teamMap.size) },
        { label: 'Peak team load', value: formatFte(peakFte) },
      ]),
    ]
  }

  // ---- Team table ----
  function renderTeam(teamMap) {
    // Heading row: "Team" + addActionsContainer on the right
    const teamHeadingRow = new Container([
      new Text('Team', { type: 'h3', class: 'app-cap-section-heading' }),
      addActionsContainer,
    ], { class: 'app-proj-cap__team-heading-row' })

    if (teamMap.size === 0) {
      teamContainer.children = [
        teamHeadingRow,
        new Text(
          'No one is on this project yet. Use "Add my allocation" or assign a Project Manager in the Edit tab.',
          { type: 'p', class: 'app-proj-cap__empty-text' }
        ),
      ]
      return
    }

    // Table header row
    const tableHeader = new Container([
      new Text('Person', { type: 'span', class: 'app-proj-cap__th' }),
      new Text('Periods', { type: 'span', class: 'app-proj-cap__th' }),
      new Text('Now', { type: 'span', class: 'app-proj-cap__th app-proj-cap__th--num' }),
      new Text('All projects this month', { type: 'span', class: 'app-proj-cap__th app-proj-cap__th--num' }),
      new Text('', { type: 'span', class: 'app-proj-cap__th' }),
    ], { class: 'app-proj-cap__team-row app-proj-cap__team-row--header' })

    const personRows = [...teamMap.values()].map(person => buildPersonRow(person))

    const table = new Container(
      [tableHeader, ...personRows],
      { class: 'app-proj-cap__team-table' }
    )

    teamContainer.children = [teamHeadingRow, table]
  }

  // ---- Single person row (table row) ----
  function buildPersonRow(person) {
    // Avatar (28px neutral) + name (medium) + roles (comma text, 12px secondary)
    const rolesStr = [...person.roles].join(', ')
    const personCell = new Container([
      new Container(
        [new Text(initials(person.displayName), { type: 'span' })],
        { class: 'app-cap-avatar app-proj-cap__avatar--sm' }
      ),
      new Container([
        new Text(person.displayName, { type: 'span', class: 'app-proj-cap__person-name' }),
        rolesStr ? new Text(rolesStr, { type: 'span', class: 'app-proj-cap__person-roles' }) : null,
      ].filter(Boolean), { class: 'app-proj-cap__person-info' }),
    ], { class: 'app-proj-cap__person-cell' })

    // Period lines
    const periodEls = person.periods.length > 0
      ? person.periods.map(p => new Container([
          new Text(formatPercent(p.fte ?? 0), { type: 'span', class: 'app-proj-cap__period-pct' }),
          new Text(formatPeriodRange(p), { type: 'span', class: 'app-proj-cap__period-dates' }),
        ], { class: 'app-proj-cap__period-line' }))
      : [new Text('No allocation set', { type: 'p', class: 'app-proj-cap__period-line app-proj-cap__period-line--empty' })]
    const periodsCell = new Container(periodEls, { class: 'app-proj-cap__periods-cell' })

    // Now cell: today's load on this project
    const todayFte = getTodayFteForPeriods(person.periods)
    let nowText, nowClass
    if (todayFte === 0 && person.periods.length > 0) {
      const futurePeriods = person.periods.filter(p => p.startDate && p.startDate > today)
      if (futurePeriods.length > 0) {
        const firstStart = futurePeriods.map(p => p.startDate).sort()[0]
        nowText = `Starts ${formatDateShort(firstStart)}`
        nowClass = 'app-proj-cap__now-cell app-proj-cap__now-cell--future'
      } else {
        nowText = formatPercent(todayFte)
        nowClass = 'app-proj-cap__now-cell'
      }
    } else {
      nowText = formatPercent(todayFte)
      nowClass = 'app-proj-cap__now-cell'
    }
    const nowCell = new Text(nowText, { type: 'span', class: nowClass })

    // Overall load placeholder -- updated asynchronously
    const overallContainer = new Container([
      new Text('...', { type: 'span', class: 'app-proj-cap__overall-loading' }),
    ], { class: 'app-proj-cap__overall-cell' })
    overallLoadContainers.set(person.email, overallContainer)

    // Actions cell
    const actionsChildren = []
    if (canEditPerson(person.email)) {
      actionsChildren.push(
        new Button('Edit', {
          variant: 'ghost',
          class: 'app-cap-text-btn',
          onClickHandler: () => {
            editor.open({
              project,
              person: { email: person.email, displayName: person.displayName },
              rows: person.periods,
              onSaved: reload,
            })
          },
        })
      )
    }
    const actionsCell = new Container(actionsChildren, { class: 'app-proj-cap__actions-cell' })

    return new Container(
      [personCell, periodsCell, nowCell, overallContainer, actionsCell],
      { class: 'app-proj-cap__team-row' }
    )
  }

  // ---- Allocation map ----
  function renderMap(teamMap, computed) {
    if (!computed || teamMap.size === 0) {
      mapContainer.children = []
      return
    }

    const { capResult, buckets } = computed

    const matrixRows = capResult.people.map(pr => ({
      key: pr.email,
      label: pr.displayName || pr.email,
      sublabel: '',
      cells: pr.buckets.map(b => ({
        fte: b.avg,
        over: b.over,
        plannedShare: b.planned,
      })),
      avgFte: pr.rangeAvg,
    }))

    const totalRow = {
      label: 'Team total',
      cells: capResult.team.buckets.map(b => ({ fte: b.avg, over: false, plannedShare: 0 })),
      avgFte: capResult.team.rangeAvg,
    }

    const matrix = buildLoadMatrix({
      buckets,
      rows: matrixRows,
      totalRow,
      unit: 'percent',
      emptyText: 'No allocation data for this period.',
    })

    mapContainer.children = [
      new Text('Allocation map', { type: 'h3', class: 'app-cap-section-heading' }),
      matrix,
    ]
  }

  // ---- Add-my-allocation and Add-person actions (into the team heading) ----
  function renderAddSections(teamMap) {
    const isCurrentUserInTeam = teamMap.has((userEmail || '').toLowerCase())
    const actionItems = []

    // "Add my allocation" for any viewer not already in the team
    if (!isCurrentUserInTeam && canEditPerson(userEmail)) {
      actionItems.push(
        new Button('Add my allocation', {
          variant: 'secondary',
          class: 'app-btn-secondary app-btn-secondary--row',
          onClickHandler: () => {
            editor.open({
              project,
              person: { email: userEmail, displayName: userDisplayName },
              rows: [],
              onSaved: reload,
            })
          },
        })
      )
    }

    // "Add person" (admin only): ComboBox + Add button
    if (siteAccessLevel === 'ADMIN') {
      const listedEmails = new Set([...teamMap.keys()])
      const p4pOptions = getP4PMemberOptions(scopeItems).filter(opt => {
        const e = (opt.value?.email || '').toLowerCase()
        return !listedEmails.has(e)
      })

      if (p4pOptions.length > 0) {
        const selectField = new FormField({ value: null })
        const selectCombo = new ComboBox(selectField, p4pOptions, {
          allowFiltering: true,
          placeholder: 'Add a P4P member',
        })
        const addPersonBtn = new Button('Add', {
          variant: 'secondary',
          class: 'app-btn-secondary app-btn-secondary--row',
          onClickHandler: () => {
            const opt = selectField.value
            if (!opt || !opt.value?.email) {
              Toast.warning('Select a person first.')
              return
            }
            editor.open({
              project,
              person: { email: opt.value.email, displayName: opt.value.displayName || opt.label },
              rows: [],
              onSaved: reload,
            })
          },
        })
        actionItems.push(
          new Container(
            [new Container([selectCombo], { class: 'app-proj-cap__add-combo' }), addPersonBtn],
            { class: 'app-proj-cap__add-person-row' }
          )
        )
      }
    }

    addActionsContainer.children = actionItems
  }

  // ---- Async: overall monthly load per team member ----
  // Loads all allocations + all projects after the tab renders.
  // Uses a generation counter to discard results from stale loads.
  function triggerOverallLoad(teamMap) {
    if (teamMap.size === 0) return
    const gen = ++loadGeneration
    ;(async () => {
      try {
        const [allRawAllocs, allRawProjects] = await Promise.all([
          siteApi.list(LIST_ALLOCATIONS).getItems(),
          siteApi.list(LIST_PROJECTS).getItems(undefined, {
            viewFields: ['UUID', 'Title', 'Status', 'StartDate', 'ExpectedEndDate', 'CloseDate'],
          }),
        ])

        if (gen !== loadGeneration) return // stale -- a reload has started

        const allNormAllocs = allRawAllocs.map(normalizeAllocation)
        const projectsByUUID = new Map(allRawProjects.map(p => [p.UUID, p]))

        const { from, to } = getRangePreset('this-month', today)
        const monthBuckets = buildBuckets(from, to, 'month')

        const people = [...teamMap.values()].map(p => ({
          email: p.email, displayName: p.displayName, isP4P: false,
        }))

        const capResult = calcCapacity({
          people,
          allocations: allNormAllocs,
          projectsByUUID,
          today,
          buckets: monthBuckets,
          statuses: CAPACITY_DEFAULT_STATUSES,
          plannedStatuses: CAPACITY_PLANNED_STATUSES,
        })

        for (const pr of capResult.people) {
          const container = overallLoadContainers.get(pr.email)
          if (!container || !container.isAlive) continue

          const monthAvg = pr.buckets[0]?.avg ?? 0
          const isOver = isOverAllocated(monthAvg)
          const pctText = formatPercent(monthAvg)

          const overallChildren = [
            new Text(pctText, {
              type: 'span',
              class: isOver
                ? 'app-proj-cap__overall-pct app-proj-cap__overall-pct--over'
                : 'app-proj-cap__overall-pct',
            }),
          ]
          if (isOver) {
            overallChildren.push(new Text('Over allocated', {
              type: 'span', class: 'app-cap-danger-text app-proj-cap__over-label',
            }))
          }
          container.children = overallChildren
        }
      } catch (err) {
        console.error('[CapacityTab] triggerOverallLoad failed', err)
        if (gen !== loadGeneration) return
        for (const container of overallLoadContainers.values()) {
          if (!container.isAlive) continue
          container.children = [
            new Text('?', { type: 'span', class: 'app-proj-cap__overall-error' }),
          ]
        }
      }
    })()
  }

  // ---- Main render (called on init and after reload) ----
  function renderAll(rawAllocs) {
    projectAllocs = rawAllocs.map(normalizeAllocation)
    overallLoadContainers = new Map() // fresh refs; old ones become orphaned

    const teamMap = buildTeamMap(projectAllocs)
    const computed = computeProjectCapResult(teamMap, projectAllocs)

    renderKpi(teamMap, computed)
    renderTeam(teamMap)         // creates addActionsContainer placeholder in heading
    renderAddSections(teamMap)  // populates addActionsContainer
    renderMap(teamMap, computed)
    triggerOverallLoad(teamMap) // async; updates overallLoadContainers
  }

  // ---- Reload callback (passed to editor.open as onSaved) ----
  async function reload() {
    try {
      const freshRaw = await siteApi.list(LIST_ALLOCATIONS).getItems({ ProjectUUID: uuid })
      renderAll(freshRaw)
    } catch (err) {
      console.error('[CapacityTab] reload failed', err)
      Toast.warning('Could not refresh allocation data.')
    }
  }

  // ---- Initial render ----
  renderAll(allocations)

  // ---- Return View with dialog included ----
  // The Dialog must be a direct child of the View so the Router calls render()
  // on it and mounts it to the DOM (hidden) before the user opens it.
  return new View([
    kpiContainer,
    teamContainer,
    mapContainer,
    editor.dialog,
  ])
}
