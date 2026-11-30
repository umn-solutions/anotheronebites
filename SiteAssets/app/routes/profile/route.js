/**
 * Profile page route.
 *
 * Shows a person's load, allocations, and project involvement.
 *
 * URL: #/profile              -> viewer's own profile
 *      ?email=x#/profile      -> admin-only view of another person's profile
 *
 * Privacy: everything visible to the VIEWER (not the target), using the same
 * access filter as home search. Allocations on projects the viewer cannot see
 * render as "Restricted project" with percent only and no link.
 *
 * Data loads in one Promise.all. Profiles list is best-effort: a missing list
 * degrades gracefully (page still works, admins see a setup hint).
 */

import {
  defineRoute, Container, Text, Button, Toast, SiteApi, CurrentUser, Router,
} from '../../libs/nofbiz/nofbiz.base.js'
import {
  LIST_PROJECTS, LIST_ALLOCATIONS,
  CAPACITY_DEFAULT_STATUSES, CAPACITY_PLANNED_STATUSES,
  isProjectClosed,
} from '../../utils/constants.js'
import { loadProfiles, findProfile, ensureProfile } from '../../utils/profiles.js'
import { normalizeAllocation, formatPercent, formatDateShort, formatPeriodRange, isAllocatableProject } from '../../utils/allocations.js'
import {
  getRangePreset, buildBuckets, calcCapacity, defaultGranularity, isOverAllocated,
} from '../../utils/capacity-calc.js'
import {
  createCapacityFilterBar, buildKpiTiles, buildLoadMatrix,
} from '../../utils/capacity-views.js'
import { createDemandChart } from '../../utils/capacity-chart.js'
import { createAllocationEditor } from '../../utils/allocation-editor.js'
import { createProjectPicker } from '../../utils/project-picker.js'
import { buildRoleEditor } from '../../utils/profile-role-editor.js'
import {
  canEditAllocation, canViewProfile,
  filterProjectsByAccess, fetchAllDelegations, deriveUserScopes,
} from '../../utils/access-control.js'
import { getProjectInvolvement } from '../../utils/involvement.js'
import { loadScopes, isP4PMember } from '../../utils/scopes.js'
import { initials } from '../../utils/display-helpers.js'
import { statusClass } from '../../utils/project-card.js'
import { loadDefinitions } from '../../utils/definitions.js'
import { consumeQueryParam } from '../../utils/query-params.js'

export default defineRoute(async (config) => {
  config.setRouteTitle('Profile')

  const siteApi = new SiteApi()
  const user = new CurrentUser()
  const viewerEmail = (user.get('email') || '').toLowerCase()
  const viewerLevel = user.accessLevel

  // ---- Determine target person ----
  // consumeQueryParam reads AND strips the param from the URL to prevent leaks.
  const paramEmail = (consumeQueryParam('email') || '').toLowerCase()

  let targetEmail = viewerEmail
  let isViewingOther = false

  if (paramEmail && paramEmail !== viewerEmail) {
    if (canViewProfile(paramEmail, viewerEmail, viewerLevel)) {
      targetEmail = paramEmail
      isViewingOther = true
    } else {
      console.warn('[profile] ignoring email param: viewer lacks canViewProfile for', paramEmail)
      Toast.warning('You can only view your own profile.')
    }
  }

  const isAdmin = viewerLevel === 'ADMIN'
  const canEdit = canEditAllocation(targetEmail, viewerEmail, viewerLevel)

  const today = new Date().toISOString().split('T')[0]

  // ---- Data loading ----
  let allProjects, allAllocsRaw, delegations, scopeItems, defs
  try {
    ;[allProjects, allAllocsRaw, delegations, scopeItems, defs] = await Promise.all([
      siteApi.list(LIST_PROJECTS).getItems(),
      siteApi.list(LIST_ALLOCATIONS).getItems(),
      fetchAllDelegations(siteApi),
      loadScopes(siteApi),
      loadDefinitions(siteApi),
    ])
  } catch (err) {
    console.error('[profile] data load failed', err)
    return [new Text('Could not load profile data. Please reload.', { type: 'p', class: 'app-error-text' })]
  }

  // Profiles: best-effort -- missing list must not break the page
  let profiles = []
  let profilesListMissing = false
  try {
    profiles = await loadProfiles(siteApi)
  } catch (err) {
    profilesListMissing = true
    // loadProfiles already logs the error
  }

  // ---- Normalize allocations and build lookup maps ----
  let personAllocs = allAllocsRaw.map(normalizeAllocation)
    .filter(a => a.email === targetEmail)

  const projectsByUUID = new Map(allProjects.map(p => [p.UUID, p]))

  // ---- Viewer visibility context ----
  const viewerScopes = deriveUserScopes(scopeItems, viewerEmail)
  const visibleProjects = filterProjectsByAccess(allProjects, viewerEmail, viewerLevel, delegations, viewerScopes)
  const visibleProjectUUIDs = new Set(visibleProjects.map(p => p.UUID))

  // ---- Target person info ----
  const targetIsP4P = isP4PMember(scopeItems, targetEmail)
  const targetProfile = findProfile(profiles, targetEmail)

  // Target display name: from profile, or from allocations, or from email
  const targetDisplayName =
    (targetProfile && targetProfile.displayName) ||
    personAllocs.find(a => a.displayName)?.displayName ||
    allProjects.find(p => (p.ProjectManagerEmail || '').toLowerCase() === targetEmail)?.ProjectManager?.displayName ||
    (!isViewingOther ? user.get('displayName') : null) ||
    targetEmail.split('@')[0]

  config.setRouteTitle(isViewingOther ? targetDisplayName : 'My Profile')

  // ---- Self-heal: create profile row for P4P member with no row ----
  if (targetIsP4P && !targetProfile && !profilesListMissing) {
    console.info('[profile] self-heal: creating profile row for', targetEmail)
    ensureProfile(siteApi, { email: targetEmail, displayName: targetDisplayName }, profiles)
      .then(created => {
        if (created) {
          profiles = [...profiles, created]
          rebuildRoleEditor()
        }
      })
      .catch(err => console.warn('[profile] self-heal ensureProfile failed', err))
  }

  // ---- Scope pills for target ----
  const targetScopeNames = scopeItems
    .filter(s => {
      const members = Array.isArray(s.Members) ? s.Members : []
      return members.some(m => m && (m.email || '').toLowerCase() === targetEmail)
    })
    .map(s => s.Title)

  // ---- Active definitions statuses ----
  const activeStatuses = defs.get('ProjectStatuses') || []

  // ---- Allocation editor (one per route) ----
  const editor = createAllocationEditor({ siteApi })

  // ---- Project picker (one per route) ----
  const picker = createProjectPicker()

  // ---- KPI tiles (computed once at load, fixed ranges) ----
  function computeKpis() {
    const person = [{ email: targetEmail, displayName: targetDisplayName, isP4P: targetIsP4P }]

    // This month
    const thisMonthRange = getRangePreset('this-month', today)
    const thisMonthBuckets = buildBuckets(thisMonthRange.from, thisMonthRange.to, 'month')
    const thisMonthResult = calcCapacity({
      people: person, allocations: personAllocs, projectsByUUID, today,
      buckets: thisMonthBuckets, statuses: CAPACITY_DEFAULT_STATUSES,
      plannedStatuses: CAPACITY_PLANNED_STATUSES,
    })
    const thisMonthLoad = thisMonthResult.people[0]?.rangeAvg ?? 0

    // Next 3 months average
    const next3Range = getRangePreset('next-3-months', today)
    const next3Buckets = buildBuckets(next3Range.from, next3Range.to, defaultGranularity(next3Range.from, next3Range.to))
    const next3Result = calcCapacity({
      people: person, allocations: personAllocs, projectsByUUID, today,
      buckets: next3Buckets, statuses: CAPACITY_DEFAULT_STATUSES,
      plannedStatuses: CAPACITY_PLANNED_STATUSES,
    })
    const next3Avg = next3Result.people[0]?.rangeAvg ?? 0

    // Peak in next 6 months
    const next6Range = getRangePreset('next-6-months', today)
    const next6Buckets = buildBuckets(next6Range.from, next6Range.to, 'month')
    const next6Result = calcCapacity({
      people: person, allocations: personAllocs, projectsByUUID, today,
      buckets: next6Buckets, statuses: CAPACITY_DEFAULT_STATUSES,
      plannedStatuses: CAPACITY_PLANNED_STATUSES,
    })
    const next6Peak = next6Result.people[0]?.rangePeak ?? 0
    const next6Over = isOverAllocated(next6Peak)

    // Active projects count: visible projects where involved or allocated
    const activeCount = visibleProjects.filter(p => {
      if (isProjectClosed(p)) return false
      const inv = getProjectInvolvement(p, targetEmail)
      const hasAlloc = personAllocs.some(a => a.projectUUID === p.UUID)
      return inv.length > 0 || hasAlloc
    }).length

    return { thisMonthLoad, next3Avg, next6Peak, next6Over, activeCount }
  }

  const kpis = computeKpis()

  const kpiContainer = buildKpiTiles([
    {
      label: 'This month',
      value: formatPercent(kpis.thisMonthLoad),
      tone: isOverAllocated(kpis.thisMonthLoad) ? 'danger' : 'default',
    },
    {
      label: 'Next 3 months (avg)',
      value: formatPercent(kpis.next3Avg),
      tone: 'default',
    },
    {
      label: 'Peak, next 6 months',
      value: formatPercent(kpis.next6Peak),
      tone: kpis.next6Over ? 'danger' : 'default',
    },
    {
      label: 'Active projects',
      value: String(kpis.activeCount),
      tone: 'default',
    },
  ])

  // ---- Demand chart ----
  const demandChart = createDemandChart({ unit: 'percent', ariaLabel: 'Personal load chart' })

  // ---- Matrix and chart containers (rebuilt on filter change) ----
  const matrixContainer = new Container([], { class: 'app-cap-section' })
  const chartSection = new Container([
    new Text('Load over time', { type: 'h3', class: 'app-cap-chart-title' }),
    new Container([
      new Container([
        new Container([], { class: 'app-cap-legend-swatch app-cap-legend-swatch--committed' }),
        new Text('Committed', { type: 'span' }),
      ], { class: 'app-cap-legend-item' }),
      new Container([
        new Container([], { class: 'app-cap-legend-swatch app-cap-legend-swatch--planned' }),
        new Text('Planned (Pipeline)', { type: 'span' }),
      ], { class: 'app-cap-legend-item' }),
      new Container([
        new Container([], { class: 'app-cap-legend-swatch app-cap-legend-swatch--capacity' }),
        new Text('Full capacity (100%)', { type: 'span' }),
      ], { class: 'app-cap-legend-item' }),
    ], { class: 'app-cap-chart-legend' }),
    demandChart.view,
  ], { class: 'app-cap-chart-wrap' })

  let currentFilterState = null

  function rebuildLoad(state) {
    currentFilterState = state
    const { from, to, granularity, statuses } = state
    const buckets = buildBuckets(from, to, granularity)
    const person = [{ email: targetEmail, displayName: targetDisplayName, isP4P: targetIsP4P }]

    const result = calcCapacity({
      people: person,
      allocations: personAllocs,
      projectsByUUID,
      today,
      buckets,
      statuses: statuses.length > 0 ? statuses : CAPACITY_DEFAULT_STATUSES,
      plannedStatuses: CAPACITY_PLANNED_STATUSES,
    })

    const personResult = result.people[0]

    // Update chart
    demandChart.update({
      buckets,
      points: (personResult?.buckets || buckets.map(() => ({ committed: 0, planned: 0 }))).map(b => ({
        committed: b.committed || 0,
        planned: b.planned || 0,
        capacity: 1,  // per-person capacity is always 1.0 FTE
        overCount: (b.over ? 1 : 0),
      })),
    })

    // Build matrix rows from person's project breakdown
    const matrixRows = (personResult?.projects || []).map(proj => {
      const isVisible = visibleProjectUUIDs.has(proj.uuid)
      return {
        key: proj.uuid,
        label: proj.title || proj.uuid,
        restricted: !isVisible,
        onLabelClick: isVisible ? () => Router.navigateTo('projects/detail', { query: { uuid: proj.uuid } }) : undefined,
        tags: isVisible ? [{ text: proj.status, tone: 'default' }] : [],
        cells: proj.buckets.map(b => ({
          fte: b.avg,
          over: false,
          plannedShare: proj.planned ? b.avg : 0,
        })),
        avgFte: proj.rangeAvg,
        planned: proj.planned,
      }
    })

    const totalRow = personResult ? {
      label: 'Total load',
      unit: 'percent',
      cells: personResult.buckets.map(b => ({
        fte: b.avg,
        over: b.over,
        plannedShare: b.planned,
      })),
      avgFte: personResult.rangeAvg,
    } : null

    matrixContainer.children = [
      new Text('Load by project', { type: 'h3', class: 'app-cap-section-heading' }),
      buildLoadMatrix({
        buckets,
        rows: matrixRows,
        totalRow,
        unit: 'percent',
        emptyText: 'No allocations for the selected range and status filters.',
      }),
    ]
  }

  // ---- Filter bar ----
  const { view: filterBarView, getState } = createCapacityFilterBar({
    today,
    statusOptions: activeStatuses,
    initialStatuses: CAPACITY_DEFAULT_STATUSES,
    showPeopleFilter: false,
    onChange: (state) => rebuildLoad(state),
  })

  // Initial build
  rebuildLoad(getState())

  // ---- Allocations section (rebuilt after saves) ----
  const allocationsContainer = new Container([], { class: 'app-profile-alloc-rows' })

  async function refreshAllocations() {
    try {
      const freshRaw = await siteApi.list(LIST_ALLOCATIONS).getItems()
      personAllocs = freshRaw.map(normalizeAllocation)
        .filter(a => a.email === targetEmail)
      rebuildAllocationsSection()
      if (currentFilterState) rebuildLoad(currentFilterState)
    } catch (err) {
      console.error('[profile] refreshAllocations failed', err)
      Toast.error('Could not refresh allocations')
    }
  }

  function buildAllocRow(project, rows) {
    const periodLines = rows.map(r => new Container([
      new Text(formatPercent(r.fte), { type: 'span', class: 'app-profile-alloc-pct' }),
      new Text(formatPeriodRange(r), { type: 'span', class: 'app-profile-alloc-dates' }),
    ], { class: 'app-profile-alloc-period-line' }))

    const titleBtn = new Button(project.Title, {
      variant: 'ghost',
      class: 'app-cap-link',
      onClickHandler: () => Router.navigateTo('projects/detail', { query: { uuid: project.UUID } }),
    })
    const statusEl = new Text(project.Status || '', { type: 'span', class: statusClass(project.Status || '') })

    const rowChildren = [
      new Container([titleBtn, statusEl], { class: 'app-profile-alloc-row__title' }),
      new Container(periodLines, { class: 'app-profile-alloc-row__periods' }),
    ]

    if (canEdit) {
      rowChildren.push(
        new Button('Edit', {
          variant: 'ghost',
          class: 'app-cap-text-btn',
          onClickHandler: () => editor.open({
            project,
            person: { email: targetEmail, displayName: targetDisplayName },
            rows,
            onSaved: refreshAllocations,
          }),
        })
      )
    }

    return new Container(rowChildren, { class: 'app-profile-alloc-row' })
  }

  function buildRestrictedAllocRow(rows) {
    const totalFte = rows.reduce((s, r) => s + r.fte, 0)
    return new Container([
      new Text('Restricted project', { type: 'span', class: 'app-profile-alloc-row__restricted' }),
      new Text(formatPercent(totalFte), { type: 'span', class: 'app-profile-alloc-pct' }),
    ], { class: 'app-profile-alloc-row app-profile-alloc-row--restricted' })
  }

  function rebuildAllocationsSection() {
    const byProject = new Map()
    for (const alloc of personAllocs) {
      if (!byProject.has(alloc.projectUUID)) byProject.set(alloc.projectUUID, [])
      byProject.get(alloc.projectUUID).push(alloc)
    }

    const rows = []
    for (const [uuid, allocRows] of byProject) {
      const isVisible = visibleProjectUUIDs.has(uuid)
      if (isVisible) {
        const project = projectsByUUID.get(uuid)
        if (project) rows.push(buildAllocRow(project, allocRows))
      } else {
        rows.push(buildRestrictedAllocRow(allocRows))
      }
    }

    if (rows.length === 0) {
      allocationsContainer.children = [
        new Text('No allocation periods found for this person.', {
          type: 'p', class: 'app-profile-empty-text',
        }),
      ]
    } else {
      allocationsContainer.children = rows
    }
  }

  rebuildAllocationsSection()

  // "Add allocation" button lives in the section heading row (canEdit is constant)
  const addAllocBtn = canEdit
    ? new Button('Add allocation', {
        variant: 'secondary',
        class: 'app-btn-secondary app-btn-secondary--row',
        onClickHandler: () => {
          const openProjects = visibleProjects.filter(isAllocatableProject)
          picker.open({
            projects: openProjects,
            person: { email: targetEmail, displayName: targetDisplayName },
            allocations: personAllocs,
            onPicked: (project, existingRows) => {
              editor.open({
                project,
                person: { email: targetEmail, displayName: targetDisplayName },
                rows: existingRows,
                onSaved: refreshAllocations,
              })
            },
          })
        },
      })
    : null

  // ---- My projects section ----
  const projectsContainer = new Container([], { class: 'app-profile-project-rows' })
  const toggleContainer = new Container([], { class: 'app-cap-granularity' })

  function getPersonProjects() {
    const result = []
    for (const p of visibleProjects) {
      const inv = getProjectInvolvement(p, targetEmail)
      const hasAlloc = personAllocs.some(a => a.projectUUID === p.UUID)
      if (inv.length > 0 || hasAlloc) {
        result.push({ project: p, roles: inv, hasAlloc })
      }
    }
    return result
  }

  const allPersonProjects = getPersonProjects()
  let currentProjectFilter = 'active'

  function rebuildToggle() {
    const btns = ['active', 'closed', 'all'].map(key => {
      const labels = { active: 'Active', closed: 'Closed', all: 'All' }
      const isActive = currentProjectFilter === key
      const btn = new Button(labels[key], {
        class: isActive
          ? 'app-cap-granularity-btn app-cap-granularity-btn--active'
          : 'app-cap-granularity-btn',
      })
      btn.setEventHandler('click', () => {
        currentProjectFilter = key
        rebuildProjectsSection()
      })
      return btn
    })
    toggleContainer.children = btns
  }

  function rebuildProjectsSection() {
    rebuildToggle()

    const filtered = allPersonProjects.filter(({ project }) => {
      const closed = isProjectClosed(project)
      if (currentProjectFilter === 'active') return !closed
      if (currentProjectFilter === 'closed') return closed
      return true
    })

    if (filtered.length === 0) {
      projectsContainer.children = [
        new Text('No projects match the current filter.', {
          type: 'p', class: 'app-profile-empty-text',
        }),
      ]
      return
    }

    const rows = filtered.map(({ project, roles, hasAlloc }) => {
      const allRoles = [...roles]
      if (hasAlloc && !allRoles.includes('Allocated')) allRoles.push('Allocated')

      const titleBtn = new Button(project.Title, {
        variant: 'ghost',
        class: 'app-cap-link',
        onClickHandler: () => Router.navigateTo('projects/detail', { query: { uuid: project.UUID } }),
      })
      const statusEl = new Text(project.Status || '', {
        type: 'span', class: statusClass(project.Status || ''),
      })

      const rolesText = allRoles.length > 0
        ? new Text(allRoles.join(', '), { type: 'span', class: 'app-profile-project-roles-text' })
        : null

      const startStr = project.StartDate ? formatDateShort(project.StartDate) : null
      const endStr = project.ExpectedEndDate ? formatDateShort(project.ExpectedEndDate) : null
      const datesStr = [startStr, endStr].filter(Boolean).join(' - ')
      const dateEl = datesStr
        ? new Text(datesStr, { type: 'span', class: 'app-profile-project-dates' })
        : null

      const rowChildren = [
        new Container([titleBtn, statusEl], { class: 'app-profile-project-row__title' }),
      ]
      if (rolesText) rowChildren.push(rolesText)
      if (dateEl) rowChildren.push(dateEl)

      return new Container(rowChildren, { class: 'app-profile-project-row' })
    })

    projectsContainer.children = rows
  }

  rebuildProjectsSection()

  // ---- Profile header ----
  const headerAvatarEl = new Container(
    [new Text(initials(targetDisplayName), { type: 'span' })],
    { class: 'app-cap-avatar app-profile-avatar' }
  )

  // Meta row: role text (non-admin, if set) + scopes as plain text + email
  const metaItems = []
  if (!isAdmin) {
    const currentRoleText = (targetProfile && targetProfile.role) ? targetProfile.role : ''
    if (currentRoleText) {
      metaItems.push(new Text(currentRoleText, { type: 'span', class: 'app-profile-meta-item' }))
    }
  }
  for (const scope of targetScopeNames) {
    metaItems.push(new Text(scope, { type: 'span', class: 'app-profile-meta-item' }))
  }
  metaItems.push(new Text(targetEmail, { type: 'span', class: 'app-profile-meta-item app-profile-meta-email' }))
  const metaRow = new Container(metaItems, { class: 'app-profile-meta-row' })

  const viewingAsNote = isViewingOther
    ? new Text('Viewing as admin', { type: 'p', class: 'app-profile-admin-note' })
    : null

  const nonP4PNote = !targetIsP4P
    ? new Text(
        'Profiles are kept for P4P members. This page shows your projects and allocations.',
        { type: 'p', class: 'app-profile-non-p4p-note' }
      )
    : null

  const setupHint = isAdmin && profilesListMissing
    ? new Text(
        'UserProfiles list not found -- run Setup to enable profile editing.',
        { type: 'p', class: 'app-profile-setup-hint' }
      )
    : null

  // Role editor wrapper -- admin only, shown on the right of the header row
  const roleEditorWrapper = new Container([], { class: 'app-profile-role-wrap' })

  function rebuildRoleEditor() {
    const freshProfile = findProfile(profiles, targetEmail)
    roleEditorWrapper.children = [
      buildRoleEditor({
        siteApi,
        profile: freshProfile || null,
        profiles,
        person: { email: targetEmail, displayName: targetDisplayName },
        isAdmin,
        onSaved: async () => {
          try {
            profiles = await loadProfiles(siteApi)
          } catch (err) {
            console.warn('[profile] could not reload profiles after role save', err)
          }
          rebuildRoleEditor()
        },
      }),
    ]
  }

  rebuildRoleEditor()

  const headerInfoChildren = [
    new Text(targetDisplayName, { type: 'h1', class: 'app-profile-name' }),
    metaRow,
  ]
  if (viewingAsNote) headerInfoChildren.push(viewingAsNote)
  if (nonP4PNote) headerInfoChildren.push(nonP4PNote)
  if (setupHint) headerInfoChildren.push(setupHint)

  const headerChildren = [
    headerAvatarEl,
    new Container(headerInfoChildren, { class: 'app-profile-header-info' }),
  ]
  if (isAdmin) headerChildren.push(roleEditorWrapper)

  const headerEl = new Container(headerChildren, { class: 'app-profile-header' })

  // ---- Section heading row helper ----
  function sectionHeadingRow(title, rightEl) {
    const children = [new Text(title, { type: 'h2', class: 'app-cap-section-heading' })]
    if (rightEl) children.push(rightEl)
    return new Container(children, { class: 'app-profile-section-heading-row' })
  }

  // ---- Final page layout ----
  const page = new Container([
    headerEl,

    // Load section
    new Container([
      sectionHeadingRow('Load'),
      kpiContainer,
      filterBarView,
      chartSection,
      matrixContainer,
    ], { class: 'app-profile-section' }),

    // Allocations section
    new Container([
      sectionHeadingRow('My allocations', addAllocBtn),
      allocationsContainer,
    ], { class: 'app-profile-section' }),

    // Projects section
    new Container([
      sectionHeadingRow('My projects', toggleContainer),
      projectsContainer,
    ], { class: 'app-profile-section' }),
  ], { class: 'app-profile-page' })

  return [page, editor.dialog, picker.dialog]
})
