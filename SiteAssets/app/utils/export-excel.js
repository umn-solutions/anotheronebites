import { hucre, downloadFile } from '../libs/nofbiz/nofbiz.excelparser.js'
import { SystemError } from '../libs/nofbiz/nofbiz.base.js'
import { LIST_PROJECTS, LIST_PROGRAMS, LIST_PROPOSALS, LIST_PROJECT_UPDATES, ACCESS_LEVELS, GDPR_CLASSIFICATIONS } from './constants.js'
import { resolveEffectiveRole, filterVisibleItems, loadVisibilityContext } from './access-control.js'
import { toImpactList, flattenImpactsForProject } from './impacts.js'
import { UPDATE_TAG_OPTIONS } from './update-payload-builder.js'

// ---------------------------------------------------------------------------
// User field flattening helpers
// ---------------------------------------------------------------------------

/**
 * Flatten a single UserIdentity object (or raw string/null) to a display name.
 * @param {*} raw - already parsed by ListApi (object, null, string, etc.)
 * @returns {string}
 */
function flattenUser(raw) {
  if (!raw) return ''
  if (Array.isArray(raw)) {
    return raw.map(flattenUser).filter(Boolean).join('; ')
  }
  if (typeof raw === 'object') {
    return raw.displayName || raw.name || ''
  }
  if (typeof raw === 'string') return raw
  return ''
}

/**
 * Flatten a TargetValues JSON array (e.g. [{value:'5000',type:'EUR'}, ...])
 * to a readable string like "5000 EUR; 300 FTE".
 * Falls back to JSON.stringify for unexpected shapes.
 * @param {*} raw - already parsed by ListApi
 * @returns {string}
 */
function flattenTargetValues(raw) {
  if (!raw) return ''
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    return raw
      .map((entry) => {
        if (entry && typeof entry === 'object') {
          const v = entry.value != null ? String(entry.value) : ''
          const t = entry.type != null ? String(entry.type) : ''
          return [v, t].filter(Boolean).join(' ')
        }
        return String(entry)
      })
      .filter(Boolean)
      .join('; ')
  }
  // Fallback: plain stringify to avoid [object Object]
  try {
    return JSON.stringify(raw)
  } catch (err) {
    console.warn('[flattenTargetValues] JSON.stringify failed', err)
    return String(raw)
  }
}

/**
 * Coerce any arbitrary value to a safe cell string.
 * Objects/arrays that are not user identities or target values will be
 * JSON-stringified so no cell ever shows [object Object].
 * @param {*} v
 * @returns {string|number|boolean}
 */
function safeCell(v) {
  if (v == null) return ''
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  if (Array.isArray(v) || typeof v === 'object') {
    try {
      return JSON.stringify(v)
    } catch (err) {
      console.warn('[safeCell] JSON.stringify failed', err)
      return String(v)
    }
  }
  return String(v)
}

// ---------------------------------------------------------------------------
// Column definitions
// ---------------------------------------------------------------------------

const PROJECTS_COLUMNS = [
  { header: 'Id', key: 'Id', width: 8 },
  { header: 'Title', key: 'Title', width: 36 },
  { header: 'UUID', key: 'UUID', width: 28 },
  { header: 'Status', key: 'Status', width: 16 },
  { header: 'Role', key: 'Role', width: 14 },
  { header: 'Category', key: 'ProjectType', width: 18 },
  { header: 'SubCategory', key: 'SubCategory', width: 18 },
  { header: 'TechProject', key: 'TechProject', width: 18 },
  { header: 'TechPhase', key: 'TechPhase', width: 16 },
  { header: 'UmbrellaProgram', key: 'UmbrellaProgram', width: 28 },
  { header: 'LinkedPrograms', key: 'LinkedPrograms', width: 36 },
  { header: 'Context', key: 'Context', width: 40 },
  { header: 'Objectives', key: 'Objectives', width: 40 },
  { header: 'StartDate', key: 'StartDate', width: 14 },
  { header: 'ExpectedEndDate', key: 'ExpectedEndDate', width: 16 },
  { header: 'CloseDate', key: 'CloseDate', width: 14 },
  { header: 'GDPRClassification', key: 'GDPRClassification', width: 36 },
  { header: 'BusinessLine', key: 'BusinessLine', width: 16 },
  { header: 'Product', key: 'Product', width: 20 },
  { header: 'ProjectManager', key: 'ProjectManager', width: 24 },
  { header: 'ProjectManagerEmail', key: 'ProjectManagerEmail', width: 28 },
  { header: 'P4PPM', key: 'P4PPM', width: 24 },
  { header: 'P4PPMEmail', key: 'P4PPMEmail', width: 28 },
  { header: 'SPOC', key: 'SPOC', width: 24 },
  { header: 'SPOCEmail', key: 'SPOCEmail', width: 28 },
  { header: 'Sponsor', key: 'Sponsor', width: 24 },
  { header: 'Stakeholders', key: 'Stakeholders', width: 36 },
  { header: 'PMMembers', key: 'PMMembers', width: 36 },
  { header: 'AccessLevel', key: 'AccessLevel', width: 16 },
  { header: 'PMScope', key: 'PMScope', width: 18 },
  { header: 'TargetType', key: 'TargetType', width: 22 },
  { header: 'TargetValues', key: 'TargetValues', width: 28 },
  { header: 'TargetScope', key: 'TargetScope', width: 18 },
  { header: 'AchievedValue', key: 'AchievedValue', width: 18 },
  { header: 'AchievedDate', key: 'AchievedDate', width: 14 },
  { header: 'Validated', key: 'Validated', width: 12 },
  { header: 'NpsScore', key: 'NpsScore', width: 12 },
  { header: 'ReviewComments', key: 'ReviewComments', width: 40 },
  { header: 'ClientFeedback', key: 'ClientFeedback', width: 40 },
  { header: 'Improvements', key: 'Improvements', width: 40 },
  { header: 'SubmittedBy', key: 'SubmittedBy', width: 24 },
  { header: 'SubmittedByEmail', key: 'SubmittedByEmail', width: 28 },
  { header: 'Impacts', key: 'Impacts', width: 60 },
]

const PROGRAMS_COLUMNS = [
  { header: 'Id', key: 'Id', width: 8 },
  { header: 'Title', key: 'Title', width: 36 },
  { header: 'UUID', key: 'UUID', width: 28 },
  { header: 'Context', key: 'Context', width: 40 },
  { header: 'ProgramSponsor', key: 'ProgramSponsor', width: 24 },
  { header: 'Stakeholders', key: 'Stakeholders', width: 36 },
  { header: 'UmbrellaProgram', key: 'UmbrellaProgram', width: 28 },
  { header: 'LinkedPrograms', key: 'LinkedPrograms', width: 36 },
  { header: 'PMScope', key: 'PMScope', width: 18 },
  { header: 'SubmittedBy', key: 'SubmittedBy', width: 24 },
  { header: 'SubmittedByEmail', key: 'SubmittedByEmail', width: 28 },
]

const PROPOSALS_COLUMNS = [
  { header: 'Id', key: 'Id', width: 8 },
  { header: 'Title', key: 'Title', width: 36 },
  { header: 'UUID', key: 'UUID', width: 28 },
  { header: 'Context', key: 'Context', width: 40 },
  { header: 'Category', key: 'ProjectType', width: 18 },
  { header: 'BusinessLine', key: 'BusinessLine', width: 16 },
  { header: 'Sponsor', key: 'Sponsor', width: 24 },
  { header: 'Status', key: 'Status', width: 16 },
  { header: 'PMScope', key: 'PMScope', width: 18 },
  { header: 'SubmittedBy', key: 'SubmittedBy', width: 24 },
  { header: 'SubmittedByEmail', key: 'SubmittedByEmail', width: 28 },
]

const UPDATES_COLUMNS = [
  { header: 'Id', key: 'Id', width: 8 },
  { header: 'Title', key: 'Title', width: 36 },
  { header: 'UUID', key: 'UUID', width: 28 },
  { header: 'ProjectUUID', key: 'ProjectUUID', width: 28 },
  { header: 'Tag', key: 'Tag', width: 14 },
  { header: 'Description', key: 'Description', width: 40 },
  { header: 'Achievements', key: 'Achievements', width: 40 },
  { header: 'Roadblocks', key: 'Roadblocks', width: 40 },
  { header: 'NextSteps', key: 'NextSteps', width: 40 },
  { header: 'ExpectedEndDate', key: 'ExpectedEndDate', width: 16 },
  { header: 'UpdateDate', key: 'UpdateDate', width: 14 },
  { header: 'SubmittedBy', key: 'SubmittedBy', width: 24 },
  { header: 'SubmittedByEmail', key: 'SubmittedByEmail', width: 28 },
]

const IMPACTS_COLUMNS = [
  { header: 'Impact #', key: 'ImpactIndex', width: 10 },
  { header: 'Target Type', key: 'TargetType', width: 22 },
  { header: 'Target Scope', key: 'TargetScope', width: 18 },
  { header: 'Target Values', key: 'TargetValues', width: 28 },
  { header: 'Achieved Value', key: 'AchievedValue', width: 18 },
  { header: 'Achieved Date', key: 'AchievedDate', width: 14 },
  { header: 'Validated', key: 'Validated', width: 12 },
]

const LAST_UPDATES_COLUMNS = [
  { header: 'Project', key: 'Title', width: 36 },
  { header: 'UUID', key: 'UUID', width: 28 },
  { header: 'Status', key: 'Status', width: 16 },
  { header: 'Project Manager', key: 'ProjectManager', width: 24 },
  { header: 'Last update date', key: 'LastUpdateDate', width: 16 },
  { header: 'Last update title', key: 'LastUpdateTitle', width: 36 },
  { header: 'Last update text', key: 'LastUpdateText', width: 60 },
  { header: 'Last update by', key: 'LastUpdateBy', width: 24 },
]

// ---------------------------------------------------------------------------
// Row mappers
// ---------------------------------------------------------------------------

function mapProjectRow(item) {
  return {
    Id: safeCell(item.Id),
    Title: safeCell(item.Title),
    UUID: safeCell(item.UUID),
    Status: safeCell(item.Status),
    Role: safeCell(item.Role),
    ProjectType: safeCell(item.ProjectType),
    SubCategory: safeCell(item.SubCategory),
    TechProject: safeCell(item.TechProject),
    TechPhase: safeCell(item.TechPhase),
    UmbrellaProgram: safeCell(item.UmbrellaProgram),
    LinkedPrograms: safeCell(item.LinkedPrograms),
    Context: safeCell(item.Context),
    Objectives: safeCell(item.Objectives),
    StartDate: safeCell(item.StartDate),
    ExpectedEndDate: safeCell(item.ExpectedEndDate),
    CloseDate: safeCell(item.CloseDate),
    GDPRClassification: safeCell(item.GDPRClassification),
    BusinessLine: safeCell(item.BusinessLine),
    Product: safeCell(item.Product),
    ProjectManager: flattenUser(item.ProjectManager),
    ProjectManagerEmail: safeCell(item.ProjectManagerEmail),
    P4PPM: flattenUser(item.P4PPM),
    P4PPMEmail: safeCell(item.P4PPMEmail),
    SPOC: flattenUser(item.SPOC),
    SPOCEmail: safeCell(item.SPOCEmail),
    Sponsor: flattenUser(item.Sponsor),
    Stakeholders: flattenUser(item.Stakeholders),
    PMMembers: flattenUser(item.PMMembers),
    AccessLevel: safeCell(item.AccessLevel),
    PMScope: safeCell(item.PMScope),
    TargetType: safeCell(item.TargetType),
    TargetValues: flattenTargetValues(item.TargetValues),
    TargetScope: safeCell(item.TargetScope),
    AchievedValue: safeCell(item.AchievedValue),
    AchievedDate: safeCell(item.AchievedDate),
    Validated: safeCell(item.Validated),
    NpsScore: safeCell(item.NpsScore),
    ReviewComments: safeCell(item.ReviewComments),
    ClientFeedback: safeCell(item.ClientFeedback),
    Improvements: safeCell(item.Improvements),
    SubmittedBy: flattenUser(item.SubmittedBy),
    SubmittedByEmail: safeCell(item.SubmittedByEmail),
    Impacts: flattenImpactsForProject(item),
  }
}

/**
 * Map one normalized impact object to a row for the Impacts sheet.
 * @param {object} impact - Normalized impact from toImpactList()
 * @param {number} index - 0-based position in the impacts array
 * @returns {object}
 */
function mapImpactRow(impact, index) {
  return {
    ImpactIndex: index + 1,
    TargetType: safeCell(impact.targetType),
    TargetScope: safeCell(impact.targetScope),
    TargetValues: flattenTargetValues(impact.targetValues),
    AchievedValue: safeCell(impact.achievedValue),
    AchievedDate: safeCell(impact.achievedDate),
    Validated: impact.validated === true ? 'Yes' : 'No',
  }
}

function mapProgramRow(item) {
  return {
    Id: safeCell(item.Id),
    Title: safeCell(item.Title),
    UUID: safeCell(item.UUID),
    Context: safeCell(item.Context),
    ProgramSponsor: flattenUser(item.ProgramSponsor),
    Stakeholders: flattenUser(item.Stakeholders),
    UmbrellaProgram: safeCell(item.UmbrellaProgram),
    LinkedPrograms: safeCell(item.LinkedPrograms),
    PMScope: safeCell(item.PMScope),
    SubmittedBy: flattenUser(item.SubmittedBy),
    SubmittedByEmail: safeCell(item.SubmittedByEmail),
  }
}

function mapProposalRow(item) {
  return {
    Id: safeCell(item.Id),
    Title: safeCell(item.Title),
    UUID: safeCell(item.UUID),
    Context: safeCell(item.Context),
    ProjectType: safeCell(item.ProjectType),
    BusinessLine: safeCell(item.BusinessLine),
    Sponsor: flattenUser(item.Sponsor),
    Status: safeCell(item.Status),
    PMScope: safeCell(item.PMScope),
    SubmittedBy: flattenUser(item.SubmittedBy),
    SubmittedByEmail: safeCell(item.SubmittedByEmail),
  }
}

function mapUpdateRow(item) {
  return {
    Id: safeCell(item.Id),
    Title: safeCell(item.Title),
    UUID: safeCell(item.UUID),
    ProjectUUID: safeCell(item.ProjectUUID),
    Tag: safeCell(item.Tag),
    Description: safeCell(item.Description),
    Achievements: safeCell(item.Achievements),
    Roadblocks: safeCell(item.Roadblocks),
    NextSteps: safeCell(item.NextSteps),
    ExpectedEndDate: safeCell(item.ExpectedEndDate),
    UpdateDate: safeCell(item.UpdateDate),
    SubmittedBy: flattenUser(item.SubmittedBy),
    SubmittedByEmail: safeCell(item.SubmittedByEmail),
  }
}

/**
 * Extract the display text from a legacy or current update record.
 * Uses Description when non-empty; otherwise composes from Achievements,
 * Roadblocks, and NextSteps (labelled) for backward compat with legacy entries.
 * @param {object} update
 * @returns {string}
 */
function getUpdateText(update) {
  if (update.Description) return safeCell(update.Description)
  const parts = []
  if (update.Achievements) parts.push(`Achievements: ${update.Achievements}`)
  if (update.Roadblocks) parts.push(`Roadblocks: ${update.Roadblocks}`)
  if (update.NextSteps) parts.push(`Next Steps: ${update.NextSteps}`)
  return parts.join(' | ')
}

/**
 * Find the latest update for a project (max UpdateDate, tie-break by highest Id).
 * @param {object[]} updates - Updates for a single project (must be non-empty)
 * @returns {object}
 */
function findLatestUpdate(updates) {
  return updates.reduce((latest, u) => {
    const uDate = u.UpdateDate || ''
    const latestDate = latest.UpdateDate || ''
    if (uDate > latestDate) return u
    if (uDate === latestDate && u.Id > latest.Id) return u
    return latest
  })
}

/**
 * Map one project + its latest update to a row for the last-updates export.
 * @param {object} project
 * @param {object|null} latestUpdate
 * @returns {object}
 */
function mapLastUpdateRow(project, latestUpdate) {
  return {
    Title: safeCell(project.Title),
    UUID: safeCell(project.UUID),
    Status: safeCell(project.Status),
    ProjectManager: flattenUser(project.ProjectManager),
    LastUpdateDate: latestUpdate ? safeCell(latestUpdate.UpdateDate) : '',
    LastUpdateTitle: latestUpdate ? safeCell(latestUpdate.Title) : '',
    LastUpdateText: latestUpdate ? getUpdateText(latestUpdate) : '',
    LastUpdateBy: latestUpdate ? flattenUser(latestUpdate.SubmittedBy) : '',
  }
}

// ---------------------------------------------------------------------------
// Shared write helper (also exported for use by import error reports)
// ---------------------------------------------------------------------------

/**
 * Build the XLSX buffer for the given sheets and trigger a browser download.
 *
 * Shared by all export functions so the mimeType constant and hucre.write
 * invocation live in exactly one place.
 *
 * @param {Array<{name: string, columns: object[], data: object[]}>} sheets
 * @param {string} filename
 * @returns {Promise<void>}
 */
export async function writeAndDownload(sheets, filename) {
  const buffer = await hucre.write({ sheets })
  downloadFile(buffer, filename, {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

/**
 * Derive a safe filename from a project's title, replacing characters that
 * are invalid in filenames. Falls back to the UUID when the sanitised title
 * is empty.
 *
 * @param {{ Title?: string, UUID?: string }} project
 * @returns {string}
 */
function buildProjectFilename(project) {
  const sanitized = (project.Title || '').replace(/[/\\:*?"<>|]/g, '_').trim()
  const base = sanitized || project.UUID || 'project'
  return base + '.xlsx'
}

// ---------------------------------------------------------------------------
// Public export functions
// ---------------------------------------------------------------------------

/**
 * Fetch all site data from SharePoint, filter by the current user's visibility
 * (same rule as home search), build a 3-sheet XLSX workbook, and trigger a
 * browser download.
 *
 * User context is resolved internally via loadVisibilityContext so there is no
 * risk of a caller accidentally passing a fail-open default.
 *
 * @param {import('../libs/nofbiz/nofbiz.base.js').SiteApi} siteApi
 * @returns {Promise<void>}
 */
export async function exportSiteDataToExcel(siteApi) {
  const [visCtx, [rawProjects, rawPrograms, rawProposals]] = await Promise.all([
    loadVisibilityContext(siteApi),
    Promise.all([
      siteApi.list(LIST_PROJECTS).getItems(),
      siteApi.list(LIST_PROGRAMS).getItems(),
      siteApi.list(LIST_PROPOSALS).getItems(),
    ]),
  ])

  const { projects, programs, proposals } = filterVisibleItems({
    projects: rawProjects,
    programs: rawPrograms,
    proposals: rawProposals,
    userEmail: visCtx.userEmail,
    siteAccessLevel: visCtx.siteAccessLevel,
    delegations: visCtx.delegations,
    userScopes: visCtx.userScopes,
  })

  await writeAndDownload(
    [
      { name: 'Projects', columns: PROJECTS_COLUMNS, data: projects.map(mapProjectRow) },
      { name: 'Programs', columns: PROGRAMS_COLUMNS, data: programs.map(mapProgramRow) },
      { name: 'Proposals', columns: PROPOSALS_COLUMNS, data: proposals.map(mapProposalRow) },
    ],
    'site-data-export.xlsx'
  )
}

/**
 * Fetch all visible projects and their most recent update, then build a
 * single-sheet XLSX workbook and trigger a browser download.
 *
 * One row per project, sorted by title. Projects without updates are listed
 * with blank update cells. Only projects the user can see via home search
 * visibility rules are included. User context is resolved internally.
 *
 * Legacy update entries that have no Description field fall back to composing
 * the text from Achievements, Roadblocks, and NextSteps (labelled).
 *
 * @param {import('../libs/nofbiz/nofbiz.base.js').SiteApi} siteApi
 * @returns {Promise<void>}
 */
export async function exportLastUpdatesToExcel(siteApi) {
  const [visCtx, [rawProjects, allUpdates]] = await Promise.all([
    loadVisibilityContext(siteApi),
    Promise.all([
      siteApi.list(LIST_PROJECTS).getItems(),
      siteApi.list(LIST_PROJECT_UPDATES).getItems(),
    ]),
  ])

  // Filter through filterVisibleItems (same code path as home search and site export).
  // programs/proposals are not needed for this report; pass empty arrays.
  const { projects } = filterVisibleItems({
    projects: rawProjects,
    programs: [],
    proposals: [],
    userEmail: visCtx.userEmail,
    siteAccessLevel: visCtx.siteAccessLevel,
    delegations: visCtx.delegations,
    userScopes: visCtx.userScopes,
  })

  // Build lookup: ProjectUUID -> updates array (only for visible projects)
  const visibleUuids = new Set(projects.map(p => p.UUID))
  const updatesByProject = new Map()
  for (const u of allUpdates) {
    if (!visibleUuids.has(u.ProjectUUID)) continue
    if (!updatesByProject.has(u.ProjectUUID)) updatesByProject.set(u.ProjectUUID, [])
    updatesByProject.get(u.ProjectUUID).push(u)
  }

  // Sort projects by title, map each to a row with its latest update
  const sortedProjects = [...projects].sort((a, b) => (a.Title || '').localeCompare(b.Title || ''))
  const rows = sortedProjects.map(project => {
    const projectUpdates = updatesByProject.get(project.UUID) || []
    const latest = projectUpdates.length ? findLatestUpdate(projectUpdates) : null
    return mapLastUpdateRow(project, latest)
  })

  const today = new Date().toISOString().split('T')[0]
  await writeAndDownload(
    [{ name: 'Last Updates', columns: LAST_UPDATES_COLUMNS, data: rows }],
    `project-last-updates-${today}.xlsx`
  )
}

/**
 * Build a 2-sheet XLSX workbook for a single project (Project + Updates) and
 * trigger a browser download.
 *
 * User context is required to enforce the same visibility rule as home search.
 * If the user has no access to the project, a non-breaking SystemError is thrown
 * and the caller's catch block should show a Toast.
 *
 * Updates are sorted newest-first. The Updates sheet is always present, even
 * when the array is empty, so headers are visible.
 *
 * @param {object} project - Parsed project item from ListApi (as returned by getItemByUUID).
 * @param {object[]} updates - Parsed ProjectUpdates items for this project.
 * @param {object} [userContext]
 * @param {string} [userContext.userEmail]
 * @param {'ADMIN'|'USER'|null} [userContext.siteAccessLevel]
 * @param {object[]} [userContext.projectDelegations] - Delegation records for this project only
 * @param {Set<string>} [userContext.userScopes]
 * @returns {Promise<void>}
 */
export async function exportProjectToExcel(project, updates, userContext = {}) {
  const {
    userEmail,
    siteAccessLevel,
    projectDelegations = [],
    userScopes = new Set(),
  } = userContext

  // Enforce access: user must be able to see this project via home search rules.
  // The check is always run. Absent context defaults siteAccessLevel to undefined
  // (not 'ADMIN'), so restricted projects correctly deny when no context is passed.
  const role = resolveEffectiveRole(project, userEmail, siteAccessLevel, projectDelegations, userScopes)
  if (!role) {
    throw new SystemError('ExportAccessDenied', 'You do not have access to export this project', { breaksFlow: false })
  }

  const sortedUpdates = [...updates].sort((a, b) => {
    const da = a.UpdateDate ? new Date(a.UpdateDate) : new Date(0)
    const db = b.UpdateDate ? new Date(b.UpdateDate) : new Date(0)
    return db - da
  })

  const impacts = toImpactList(project)

  await writeAndDownload(
    [
      { name: 'Project', columns: PROJECTS_COLUMNS, data: [mapProjectRow(project)] },
      { name: 'Updates', columns: UPDATES_COLUMNS, data: sortedUpdates.map(mapUpdateRow) },
      { name: 'Impacts', columns: IMPACTS_COLUMNS, data: impacts.map(mapImpactRow) },
    ],
    buildProjectFilename(project)
  )
}

// ---------------------------------------------------------------------------
// Import template builder
// ---------------------------------------------------------------------------

// Max rows allowed per import file (documented in Instructions sheet).
export const IMPORT_MAX_PROJECTS = 500
export const IMPORT_MAX_UPDATES = 2000

const TEMPLATE_PROJECTS_COLUMNS = [
  { header: 'Pivot ID (leave empty to create)', key: 'pivotId', width: 34 },
  { header: 'Role *', key: 'role', width: 16 },
  { header: 'Project name *', key: 'projectName', width: 36 },
  { header: 'Project manager (email, Leading)', key: 'projectManager', width: 34 },
  { header: 'Context', key: 'context', width: 40 },
  { header: 'Objectives', key: 'objectives', width: 40 },
  { header: 'Category *', key: 'category', width: 20 },
  { header: 'Sub category', key: 'subCategory', width: 22 },
  { header: 'Tech project', key: 'techProject', width: 22 },
  { header: 'Tech phase', key: 'techPhase', width: 20 },
  { header: 'Start date *', key: 'startDate', width: 16 },
  { header: 'Expected end date (Leading)', key: 'expectedEndDate', width: 28 },
  { header: 'Umbrella (Pivot ID or exact name)', key: 'umbrella', width: 36 },
  { header: 'Access level (Leading)', key: 'accessLevel', width: 24 },
  { header: 'GDPR classification (Leading)', key: 'gdprClassification', width: 42 },
  { header: 'Business line', key: 'businessLine', width: 22 },
  { header: 'Product', key: 'product', width: 20 },
  { header: 'Sponsors (emails, semicolons)', key: 'sponsors', width: 36 },
  { header: 'Stakeholders (emails, semicolons)', key: 'stakeholders', width: 36 },
  { header: 'PM members (emails, semicolons, P4P)', key: 'pmMembers', width: 40 },
  { header: 'P4P PM (email, Contributing)', key: 'p4pPm', width: 30 },
  { header: 'SPOC (email, Contributing)', key: 'spoc', width: 28 },
  { header: 'Status *', key: 'status', width: 18 },
  { header: 'PM scope *', key: 'pmScope', width: 20 },
]

const TEMPLATE_UPDATES_COLUMNS = [
  { header: 'Project (Pivot ID or exact name) *', key: 'project', width: 36 },
  { header: 'Update date (YYYY-MM-DD)', key: 'updateDate', width: 26 },
  { header: 'Title', key: 'title', width: 32 },
  { header: 'Tag', key: 'tag', width: 16 },
  { header: 'Description *', key: 'description', width: 60 },
  { header: 'Author email', key: 'authorEmail', width: 30 },
]

const TEMPLATE_EXISTING_PROJECTS_COLUMNS = [
  { header: 'Pivot ID', key: 'uuid', width: 28 },
  { header: 'Project name', key: 'title', width: 36 },
  { header: 'Status', key: 'status', width: 16 },
  { header: 'Project manager', key: 'projectManager', width: 24 },
]

/**
 * Pad a list of arrays to the same length by appending empty-string rows.
 * Returns an array of row objects where each key maps to one column of values.
 *
 * @param {Record<string, string[]>} columnMap - { columnKey: values[] }
 * @returns {Record<string, string>[]}
 */
function zipColumnsToRows(columnMap) {
  const entries = Object.entries(columnMap)
  if (entries.length === 0) return []
  const maxLen = entries.reduce((m, [, v]) => Math.max(m, v.length), 0)
  const rows = []
  for (let i = 0; i < maxLen; i++) {
    const row = {}
    for (const [key, values] of entries) {
      row[key] = i < values.length ? values[i] : ''
    }
    rows.push(row)
  }
  return rows
}

/**
 * Download the Pivot import template as an XLSX workbook.
 *
 * The workbook has 5 sheets:
 *   1. Instructions -- how to fill the template, formats, what import does/does not do
 *   2. Projects -- one header row + example row (skipped on import when Role = [EXAMPLE])
 *   3. Updates -- one header row + example row
 *   4. Existing Projects -- pre-filled from current platform projects (reference, read-only intent)
 *   5. Lists -- all allowed values at download time (Categories, Statuses, Tags, etc.)
 *
 * Note: hucre does not support writing cell dropdown validations (dataValidations XML is
 * read-only in this bundle). The Lists sheet serves as the reference for allowed values.
 *
 * @param {object} siteApi - SiteApi instance
 * @param {object} defs - Loaded definitions Map from loadDefinitions(siteApi)
 * @param {object[]} scopeItems - Active scope items from loadScopes(siteApi)
 * @param {object[]} existingProjects - All accessible projects for the Existing Projects sheet
 * @returns {Promise<void>}
 */
export async function exportImportTemplate(siteApi, defs, scopeItems, existingProjects) {
  const today = new Date().toISOString().split('T')[0]
  const filename = `pivot-import-template-${today}.xlsx`

  // Sheet 1: Instructions
  const instructionRows = [
    { text: 'PIVOT IMPORT TEMPLATE' },
    { text: `Generated: ${today}` },
    { text: '' },
    { text: 'HOW TO FILL THIS TEMPLATE' },
    { text: '- Fill the Projects sheet to create new projects or update existing ones (one row = one project).' },
    { text: '- Fill the Updates sheet with Project Log entries to add (one row = one entry).' },
    { text: '- Columns marked with * are required when creating.' },
    { text: '- Delete the [EXAMPLE] row before uploading.' },
    { text: '' },
    { text: 'TWO MODES FOR PROJECT ROWS' },
    { text: 'CREATE: leave the Pivot ID column empty. All required fields (*) must be filled.' },
    { text: 'UPDATE: paste a Pivot ID from the Existing Projects sheet. Only the Pivot ID is required;' },
    { text: '        any empty cell means "keep current value". Only non-sensitive fields are updated (see below).' },
    { text: '' },
    { text: 'DATE FORMAT: YYYY-MM-DD (e.g. 2026-11-30). Excel date cells are also accepted.' },
    { text: 'PEOPLE: enter email addresses (e.g. john.doe@example.com). Multiple emails: separate with semicolons.' },
    { text: 'UMBRELLA: enter a Pivot ID (e.g. PROJ_1234_01012026) or the exact program/project name.' },
    { text: '' },
    { text: 'WHAT THE IMPORT DOES' },
    { text: '- Creates new projects (Pivot ID empty).' },
    { text: '- Updates non-sensitive fields on existing projects (Pivot ID filled).' },
    { text: '- Adds Project Log entries to projects (existing or created by this file).' },
    { text: '- A create row whose name already exists on the platform will be reported as an error.' },
    { text: '' },
    { text: 'UPDATABLE FIELDS (non-sensitive, Pivot ID must be filled)' },
    { text: 'Context, Objectives, Category, Sub category, Tech project, Tech phase,' },
    { text: 'Start date, Expected end date, GDPR classification, Business line, Product,' },
    { text: 'Sponsors, Stakeholders, SPOC (Contributing projects only), Status.' },
    { text: '' },
    { text: 'LOCKED FIELDS (never changed by import, edit on the project page instead)' },
    { text: 'Project name, Role, Project manager, P4P PM, PM members, Access level, PM scope, Umbrella.' },
    { text: '' },
    { text: 'SPONSORS AND STAKEHOLDERS ON UPDATE ROWS' },
    { text: 'A filled Sponsors or Stakeholders cell replaces the entire current list.' },
    { text: 'Leave the cell empty to keep the current list unchanged.' },
    { text: '' },
    { text: 'WHAT THE IMPORT DOES NOT DO' },
    { text: '- Does not close, reopen, or delete projects.' },
    { text: '- Does not create programs, proposals, or allocations.' },
    { text: '' },
    { text: `LIMITS: max ${IMPORT_MAX_PROJECTS} project rows and ${IMPORT_MAX_UPDATES} update rows per file.` },
    { text: '' },
    { text: 'ROLE VALUES: Leading (your team owns delivery) | Contributing (another team leads).' },
    { text: 'Leading projects require: Project manager, Expected end date, Access level, GDPR classification.' },
    { text: 'Contributing projects require: P4P PM.' },
    { text: '' },
    { text: 'ACCESS LEVEL values: NoRestriction | Internal | Confidential' },
    { text: 'Only admins can create Confidential projects.' },
    { text: '' },
    { text: 'GDPR CLASSIFICATION values: see Lists sheet.' },
    { text: 'CATEGORY values: see Lists sheet.' },
    { text: 'STATUS values: see Lists sheet (Completed is not allowed; use Close Project in the app).' },
    { text: 'TAG values: Update | Milestone | Risk | Decision' },
    { text: '' },
    { text: 'EXISTING PROJECTS sheet: reference of current platform projects.' },
    { text: 'Copy a Pivot ID into the first column of a Projects row to update that project.' },
    { text: 'Copy a Pivot ID into the Updates sheet to link log entries to existing projects.' },
    { text: '' },
    { text: 'PROJECTS SHEET EXAMPLE ROW (create)' },
    { text: 'Pivot ID: (empty), Role: Leading, Project name: My New Project, Project manager: john.doe@example.com,' },
    { text: 'Category: Tech, Start date: 2026-01-10, Expected end date: 2026-12-31,' },
    { text: 'Access level: Internal, GDPR classification: Contact Information (CPD),' },
    { text: 'Status: Pipeline, PM scope: P4P' },
    { text: '' },
    { text: 'UPDATES SHEET EXAMPLE ROW' },
    { text: 'Project: (Pivot ID or exact project name), Update date: 2026-11-30,' },
    { text: 'Title: Week 23/11, Tag: Update, Description: Progress this week...,' },
    { text: 'Author email: (leave blank to use the importing admin)' },
  ]

  // Sheet 2: Projects (headers + example row marked with [EXAMPLE])
  const exampleProjectRow = {
    pivotId: '',
    role: '[EXAMPLE - DELETE BEFORE IMPORT]',
    projectName: 'My New Project',
    projectManager: 'john.doe@example.com',
    context: 'Short description of the project',
    objectives: 'What success looks like',
    category: 'Tech',
    subCategory: '',
    techProject: '',
    techPhase: '',
    startDate: today,
    expectedEndDate: '',
    umbrella: '',
    accessLevel: 'Internal',
    gdprClassification: 'Contact Information (CPD)',
    businessLine: '',
    product: '',
    sponsors: '',
    stakeholders: '',
    pmMembers: '',
    p4pPm: '',
    spoc: '',
    status: 'Pipeline',
    pmScope: scopeItems.length > 0 ? scopeItems[0].Title : '',
  }

  // Sheet 3: Updates (headers + example row)
  const exampleUpdateRow = {
    project: '[EXAMPLE - DELETE BEFORE IMPORT]',
    updateDate: today,
    title: getMondayLabel(),
    tag: 'Update',
    description: 'Short description of this update',
    authorEmail: '',
  }

  // Sheet 4: Existing Projects (pre-filled)
  const existingProjectsData = (existingProjects || []).map(p => ({
    uuid: safeCell(p.UUID),
    title: safeCell(p.Title),
    status: safeCell(p.Status),
    projectManager: flattenUser(p.ProjectManager),
  }))

  // Sheet 5: Lists (all allowed values, one column per category, padded to same length)
  const categories = defs.get('ProjectTypes') || []
  const statuses = (defs.get('ProjectStatuses') || []).filter(s => s !== 'Completed')
  const techProjects = defs.get('TechProjects') || []
  const techPhases = defs.get('TechPhases') || []
  const businessLines = defs.get('BusinessLines') || []
  const pmScopes = scopeItems.map(s => s.Title)
  const tags = UPDATE_TAG_OPTIONS
  const accessLevels = ACCESS_LEVELS
  const gdprClassifications = GDPR_CLASSIFICATIONS

  const listColumnMap = {
    categories,
    statuses,
    techProjects,
    techPhases,
    businessLines,
    pmScopes,
    tags,
    accessLevels,
    gdprClassifications,
  }
  const listsColumns = [
    { header: 'Categories', key: 'categories', width: 22 },
    { header: 'Statuses', key: 'statuses', width: 18 },
    { header: 'Tech projects', key: 'techProjects', width: 22 },
    { header: 'Tech phases', key: 'techPhases', width: 18 },
    { header: 'Business lines', key: 'businessLines', width: 22 },
    { header: 'PM scopes', key: 'pmScopes', width: 18 },
    { header: 'Update tags', key: 'tags', width: 16 },
    { header: 'Access levels', key: 'accessLevels', width: 18 },
    { header: 'GDPR classifications', key: 'gdprClassifications', width: 48 },
  ]

  await writeAndDownload(
    [
      {
        name: 'Instructions',
        columns: [{ header: 'Instructions', key: 'text', width: 100 }],
        data: instructionRows,
      },
      {
        name: 'Projects',
        columns: TEMPLATE_PROJECTS_COLUMNS,
        data: [exampleProjectRow],
      },
      {
        name: 'Updates',
        columns: TEMPLATE_UPDATES_COLUMNS,
        data: [exampleUpdateRow],
      },
      {
        name: 'Existing Projects',
        columns: TEMPLATE_EXISTING_PROJECTS_COLUMNS,
        data: existingProjectsData,
      },
      {
        name: 'Lists',
        columns: listsColumns,
        data: zipColumnsToRows(listColumnMap),
      },
    ],
    filename
  )
}
