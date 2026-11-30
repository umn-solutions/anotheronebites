import {
  defineRoute, ViewSwitcher, View, Container, Text, Card, LinkButton, Button, SiteApi, CurrentUser, Toast
} from '../../libs/nofbiz/nofbiz.base.js'
import { exportSiteDataToExcel, exportLastUpdatesToExcel } from '../../utils/export-excel.js'
import { LIST_DEFINITIONS, LIST_SCOPES, LIST_PROJECTS, LIST_PROGRAMS, P4P_SCOPE_TITLE } from '../../utils/constants.js'
import { getPlatformMemberOptions } from '../../utils/members.js'
import { getP4PMembers } from '../../utils/scopes.js'
import { buildDefsFromItems } from '../../utils/definitions.js'
import { createDefinitionsTab } from './utils/definitions-tab.js'
import { createTeamTab } from './utils/team-tab.js'
import { createScopesTab } from './utils/scopes-tab.js'
import { createImportTab } from './utils/import-tab.js'
import { createPeopleTab } from './utils/people-tab.js'
import { createOverviewTab } from './utils/overview-tab.js'
import { createAllocationEditor } from '../../utils/allocation-editor.js'
import { createProjectPicker } from '../../utils/project-picker.js'
import { isAllocatableProject } from '../../utils/allocations.js'
import { createNoAccessView } from '../../utils/no-access-view.js'

export default defineRoute(async (config) => {
  config.setRouteTitle('Admin Area')

  if (new CurrentUser().accessLevel !== 'ADMIN') {
    console.warn('[Admin] access denied', { userEmail: new CurrentUser().get('email') })
    config.setRouteTitle('No access')
    return [createNoAccessView('The Admin area is only available to admins.')]
  }

  const CATEGORY_MAP = [
    ['ProjectTypes', 'Categories'],
    ['SubCategories', 'Sub Categories'],
    ['TechProjects', 'Tech Projects'],
    ['TechPhases', 'Tech Phases'],
    ['ProjectStatuses', 'Project Statuses'],
    ['BusinessLines', 'Business Lines'],
    ['TargetTypes', 'Target Types'],
    ['TargetValueTypes', 'Target Value Types'],
  ]

  const siteApi = new SiteApi()
  const listApi = siteApi.list(LIST_DEFINITIONS)
  const scopesListApi = siteApi.list(LIST_SCOPES)
  const [initialItems, scopeItems, memberOptions, allProjects, allPrograms] = await Promise.all([
    listApi.getItems(),
    scopesListApi.getItems(),
    getPlatformMemberOptions(siteApi),
    siteApi.list(LIST_PROJECTS).getItems(),
    siteApi.list(LIST_PROGRAMS).getItems(),
  ])

  const defs = buildDefsFromItems(initialItems)

  // ------------------------------------------------------------------
  // Ensure P4P scope exists (idempotent). P4P is the allocation pool
  // and must always be active. Admins have write access so this is safe here.
  // ------------------------------------------------------------------

  const p4pRow = scopeItems.find(s => s.Title === P4P_SCOPE_TITLE)
  if (!p4pRow) {
    try {
      await scopesListApi.createItem({ Title: P4P_SCOPE_TITLE, IsActive: 'true', Members: [] })
    } catch (err) {
      console.error('[Admin] Failed to create P4P scope', err)
      Toast.error('Could not create the P4P scope. Please reload.')
    }
  } else if (p4pRow.IsActive === false || p4pRow.IsActive === 'false') {
    try {
      await scopesListApi.updateItem(p4pRow.Id, { IsActive: 'true' }, p4pRow['odata.etag'])
    } catch (err) {
      console.error('[Admin] Failed to re-enable P4P scope', err)
      Toast.error('Could not re-enable the P4P scope. Please reload.')
    }
  }

  // p4pMembers: UserIdentity[] from the P4P scope (allocation pool)
  const p4pMembers = getP4PMembers(scopeItems)

  // projectsByUUID map -- used by editor callbacks to resolve project objects
  const projectsByUUID = new Map(allProjects.map(p => [p.UUID, p]))

  // Single allocation editor shared across all admin tabs
  const editor = createAllocationEditor({ siteApi })
  const picker = createProjectPicker()

  // onEditAllocation: open editor for a specific person + project
  function onEditAllocation({ projectUUID, person, existingRows }) {
    const project = projectsByUUID.get(projectUUID)
    if (!project) {
      Toast.error('Project not found')
      return
    }
    editor.open({
      project,
      person,
      rows: existingRows,
      onSaved: () => { teamTabReload(); overviewReload() },
    })
  }

  // onAddPersonToProject: open editor with a person picker, pre-scoped to a project
  function onAddPersonToProject({ projectUUID, options, rowsForEmail }) {
    const project = projectsByUUID.get(projectUUID)
    if (!project) {
      Toast.error('Project not found')
      return
    }
    const emptyPerson = { email: '', displayName: '' }
    editor.open({
      project,
      person: emptyPerson,
      rows: [],
      onSaved: () => { teamTabReload(); overviewReload() },
      personPicker: { editable: true, options, rowsForEmail },
    })
  }

  // onAddAllocation: pick a project first, then open editor
  function onAddAllocation({ email, displayName, allocations = [] }) {
    const person = { email, displayName }
    const openProjects = allProjects.filter(isAllocatableProject)
    picker.open({
      projects: openProjects,
      person,
      allocations,  // person's current rows: an existing project opens with its periods
      onPicked: (project, existingRows) => {
        editor.open({
          project,
          person,
          rows: existingRows,
          onSaved: () => { teamTabReload(); overviewReload() },
        })
      },
    })
  }

  const { tabGroup: definitionsTabGroup } = createDefinitionsTab({
    listApi,
    initialItems,
    categoryMap: CATEGORY_MAP,
  })

  const {
    view: overviewView,
    onDeactivate: overviewOnDeactivate,
    reload: overviewReload,
  } = createOverviewTab({ siteApi, allProjects, allPrograms, p4pMembers })

  const { view: teamView, onActivate: teamTabOnActivate, reload: teamTabReload } = await createTeamTab({
    siteApi,
    p4pMembers,
    onEditAllocation,
    onAddAllocation,
    onAddPersonToProject,
  })
  const { view: peopleView, onActivate: peopleTabOnActivate } = await createPeopleTab({
    siteApi,
    scopeItems,
    p4pMembers,
    editor,
    picker,
  })
  const { view: scopesView, onActivate: scopesTabOnActivate } = createScopesTab({ listApi: scopesListApi, scopeItems, memberOptions, siteApi })

  const user = new CurrentUser()
  const currentUserIdentity = { email: user.get('email'), displayName: user.get('displayName') }
  const importView = createImportTab({
    siteApi,
    defs,
    scopeItems,
    existingProjects: allProjects,
    existingPrograms: allPrograms,
    currentUserIdentity,
  })

  // ------------------------------------------------------------------
  // Sidebar Navigation
  // ------------------------------------------------------------------

  const NAV_ITEMS = [
    { key: 'overview', label: 'Global overview' },
    { key: 'definitions', label: 'Definitions' },
    { key: 'team', label: 'Capacity' },
    { key: 'people', label: 'People' },
    { key: 'scopes', label: 'Scopes' },
    { key: 'import', label: 'Import' },
  ]

  const navContainers = new Map()

  function setActiveNav(activeKey) {
    for (const [key, container] of navContainers) {
      if (key === activeKey) {
        container.instance?.addClass('app-admin-nav-item--active')
      } else {
        container.instance?.removeClass('app-admin-nav-item--active')
      }
    }
  }

  const navItems = NAV_ITEMS.map(({ key, label }) => {
    const btn = new Button(label, { variant: 'ghost', class: 'app-admin-nav-btn' })
    btn.setEventHandler('click', () => adminSwitcher.setView(key))
    // The first view is shown without a switch, so mark it active up front.
    const isDefault = key === NAV_ITEMS[0].key
    const item = new Container([btn], { class: isDefault ? 'app-admin-nav-item app-admin-nav-item--active' : 'app-admin-nav-item' })
    navContainers.set(key, item)
    return item
  })

  const sidebar = new Container(navItems, { class: 'app-dashboard-sidebar' })

  // ------------------------------------------------------------------
  // ViewSwitcher
  // ------------------------------------------------------------------

  const switcherTarget = new Container([], { id: 'admin-switcher-target' })

  const adminSwitcher = new ViewSwitcher(
    [
      ['overview', overviewView],
      ['definitions', new View([definitionsTabGroup])],
      ['team', teamView],
      ['people', peopleView],
      ['scopes', scopesView],
      ['import', importView],
    ],
    {
      containerSelector: '#admin-switcher-target',
      onRefreshHandler: (activeViewName) => {
        setActiveNav(activeViewName)
        // Overview activation runs from its own View handler (also on first render).
        if (activeViewName !== 'overview') overviewOnDeactivate()
        if (activeViewName === 'team') teamTabOnActivate()
        if (activeViewName === 'people') peopleTabOnActivate()
        if (activeViewName === 'scopes') scopesTabOnActivate()
      },
    }
  )

  const contentArea = new Container([switcherTarget, adminSwitcher], { class: 'app-admin-content' })

  // ------------------------------------------------------------------
  // Layout
  // ------------------------------------------------------------------

  const layoutContainer = new Container([sidebar, contentArea], { class: 'app-dashboard-layout' })

  const exportBtn = new Button('Export to Excel', {
    variant: 'primary',
    class: 'app-btn-primary',
    onClickHandler: async () => {
      exportBtn.isLoading = true
      const loading = Toast.loading('Exporting site data...')
      try {
        await exportSiteDataToExcel(siteApi)
        loading.success('Export ready')
      } catch (err) {
        console.error('[Admin export] failed', err)
        loading.error('Export failed')
      } finally {
        exportBtn.isLoading = false
      }
    },
  })

  const exportUpdatesBtn = new Button('Export last updates', {
    variant: 'primary',
    class: 'app-btn-primary',
    onClickHandler: async () => {
      exportUpdatesBtn.isLoading = true
      const loading = Toast.loading('Exporting last updates...')
      try {
        await exportLastUpdatesToExcel(siteApi)
        loading.success('Export ready')
      } catch (err) {
        console.error('[Admin export last updates] failed', err)
        loading.error('Export failed')
      } finally {
        exportUpdatesBtn.isLoading = false
      }
    },
  })

  const pageHeader = new Card([
    new Container([
      new Text('Admin Area', { type: 'h2' }),
      new Container([
        new LinkButton('Back to Home', '/', { variant: 'secondary' }),
        exportUpdatesBtn,
        exportBtn,
      ], { class: 'app-detail-header-actions' }),
    ], { class: 'app-detail-header' }),
  ], { class: 'app-detail-header-card' })

  // Dialogs render hidden; Router calls render() when they're in the return array
  return [pageHeader, layoutContainer, editor.dialog, picker.dialog]
})
