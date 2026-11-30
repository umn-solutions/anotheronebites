import { searchUsers } from '../../../libs/nofbiz/nofbiz.base.js'
import { ACCESS_LEVELS, GDPR_CLASSIFICATIONS, PROJECT_STATUS_COMPLETED, isProjectClosed } from '../../../utils/constants.js'
import { UPDATE_TAG_OPTIONS, getMondayLabel } from '../../../utils/update-payload-builder.js'

const PROJECT_COL = {
  PIVOT_ID: 'pivot id (leave empty to create)',
  ROLE: 'role *',
  NAME: 'project name *',
  PM: 'project manager (email, leading)',
  CONTEXT: 'context',
  OBJECTIVES: 'objectives',
  CATEGORY: 'category *',
  SUB_CATEGORY: 'sub category',
  TECH_PROJECT: 'tech project',
  TECH_PHASE: 'tech phase',
  START_DATE: 'start date *',
  END_DATE: 'expected end date (leading)',
  UMBRELLA: 'umbrella (pivot id or exact name)',
  ACCESS_LEVEL: 'access level (leading)',
  GDPR: 'gdpr classification (leading)',
  BUSINESS_LINE: 'business line',
  PRODUCT: 'product',
  SPONSORS: 'sponsors (emails, semicolons)',
  STAKEHOLDERS: 'stakeholders (emails, semicolons)',
  PM_MEMBERS: 'pm members (emails, semicolons, p4p)',
  P4P_PM: 'p4p pm (email, contributing)',
  SPOC: 'spoc (email, contributing)',
  STATUS: 'status *',
  PM_SCOPE: 'pm scope *',
}

const UPDATE_COL = {
  PROJECT: 'project (pivot id or exact name) *',
  DATE: 'update date (yyyy-mm-dd)',
  TITLE: 'title',
  TAG: 'tag',
  DESCRIPTION: 'description *',
  AUTHOR: 'author email',
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Normalize a row's field value: trim and lowercase for header matching.
 * @param {Record<string, unknown>} row
 * @param {string} headerKey - lowercased header string from PROJECT_COL/UPDATE_COL
 * @returns {string}
 */
function getField(row, headerKey) {
  for (const [k, v] of Object.entries(row)) {
    if (k.trim().toLowerCase() === headerKey) {
      return v == null ? '' : String(v).trim()
    }
  }
  return ''
}

/**
 * Split a semicolon-separated email list into trimmed non-empty strings.
 * @param {string} raw
 * @returns {string[]}
 */
function splitEmails(raw) {
  if (!raw) return []
  return raw.split(';').map(s => s.trim()).filter(Boolean)
}

/**
 * Normalize a date value from an XLSX row.
 * Accepts:
 *   - ISO string "YYYY-MM-DD"
 *   - Excel serial number (days since 1900-01-01, Lotus 1-2-3 bug applies)
 * Returns "YYYY-MM-DD" or '' for unrecognized/empty values.
 *
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeDate(raw) {
  if (!raw) return ''
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const d = new Date(s)
      if (!isNaN(d.getTime())) return s
    }
    return ''
  }
  if (typeof raw === 'number' && raw > 0) {
    // Excel serial date: 1 = 1900-01-01, but Lotus bug counts 1900-02-29 (day 60) as valid.
    // Subtract 1 for 0-based, then subtract 1 again for the Lotus bug.
    const epoch = new Date(Date.UTC(1900, 0, 1))
    epoch.setUTCDate(epoch.getUTCDate() + Math.floor(raw) - 2)
    if (isNaN(epoch.getTime())) return ''
    const yyyy = epoch.getUTCFullYear()
    const mm = String(epoch.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(epoch.getUTCDate()).padStart(2, '0')
    return `${yyyy}-${mm}-${dd}`
  }
  return ''
}

/**
 * Build a Map from lowercased email to { email, displayName } from platform members.
 * @param {Array<{ label: string, value: { email: string, displayName: string } }>} memberOptions
 * @returns {Map<string, { email: string, displayName: string }>}
 */
export function buildPlatformMemberMap(memberOptions) {
  const map = new Map()
  for (const opt of (memberOptions || [])) {
    const identity = opt.value || opt
    if (identity?.email) {
      map.set(identity.email.toLowerCase(), { email: identity.email, displayName: identity.displayName || '' })
    }
  }
  return map
}

/**
 * Build a Set of lowercased emails from the P4P scope members.
 * @param {object[]} scopeItems
 * @param {string} p4pScopeTitle
 * @returns {Set<string>}
 */
export function buildP4PMemberEmailSet(scopeItems, p4pScopeTitle) {
  const p4p = (scopeItems || []).find(s => s.Title === p4pScopeTitle)
  if (!p4p || !Array.isArray(p4p.Members)) return new Set()
  return new Set(p4p.Members.filter(m => m?.email).map(m => m.email.toLowerCase()))
}

// ---------------------------------------------------------------------------
// People resolver
// ---------------------------------------------------------------------------

/**
 * Resolve an email to a UserIdentity object.
 * Checks the platform member Map first, then falls back to searchUsers (AD).
 * Results are cached across the validation run so each email is resolved once.
 *
 * @param {string} email
 * @param {Map<string, { email: string, displayName: string }>} memberMap
 * @param {Map<string, { email: string, displayName: string }|null>} cache
 * @returns {Promise<{ email: string, displayName: string }|null>}
 */
async function resolveEmail(email, memberMap, cache) {
  const key = email.toLowerCase()
  if (cache.has(key)) return cache.get(key)

  // Check platform members first (fast, no network call)
  if (memberMap.has(key)) {
    const identity = memberMap.get(key)
    cache.set(key, identity)
    return identity
  }

  // Fall back to AD search
  try {
    const results = await searchUsers(email, { maximumSuggestions: 1 })
    const found = results.find(r => r.EntityData?.Email?.toLowerCase() === key)
    if (found) {
      const identity = { email: found.EntityData.Email, displayName: found.DisplayText || found.EntityData.Email }
      cache.set(key, identity)
      return identity
    }
  } catch (err) {
    console.warn('[import-validator] searchUsers failed for', email, err)
  }

  cache.set(key, null)
  return null
}

/**
 * Resolve all unique emails in a batch before row validation begins.
 * Returns the same cache Map that resolveEmail uses, pre-populated.
 *
 * @param {string[]} uniqueEmails
 * @param {Map<string, { email: string, displayName: string }>} memberMap
 * @returns {Promise<Map<string, { email: string, displayName: string }|null>>}
 */
async function batchResolveEmails(uniqueEmails, memberMap) {
  const cache = new Map()
  await Promise.all(uniqueEmails.map(email => resolveEmail(email, memberMap, cache)))
  return cache
}

// ---------------------------------------------------------------------------
// Identity list helpers
// ---------------------------------------------------------------------------

/**
 * Extract a sorted array of lowercased emails from a user identity field value.
 * Handles: array of {email,...}, single {email,...} object (legacy), empty/null.
 *
 * @param {unknown} val - Auto-parsed field value from ListApi
 * @returns {string[]}
 */
function extractEmailList(val) {
  if (!val) return []
  if (Array.isArray(val)) return val.map(i => (i?.email || '').toLowerCase()).filter(Boolean)
  if (typeof val === 'object' && val.email) return [val.email.toLowerCase()]
  return []
}

// ---------------------------------------------------------------------------
// Row validators
// ---------------------------------------------------------------------------

/**
 * Validate a single project UPDATE row (Pivot ID is set).
 * Empty cells mean "keep current value" -- they are not validated and not diffed.
 * Returns { errors, warnings, changedFields, changedFieldNames, projectName }.
 * changedFields is null when no field differs (no-changes row).
 *
 * @param {Record<string, unknown>} row
 * @param {number} rowNum
 * @param {string} pivotId
 * @param {object} ctx
 * @returns {{ errors: string[], warnings: string[], changedFields: object|null, changedFieldNames: string[], projectName: string }}
 */
function validateProjectUpdateRow(row, rowNum, pivotId, ctx) {
  const errors = []
  const warnings = []

  const existingProject = ctx.existingProjects.find(p => p.UUID === pivotId)
  if (!existingProject) {
    return {
      errors: [`Pivot ID ${pivotId} not found. Copy it from the Existing Projects sheet.`],
      warnings: [],
      changedFields: null,
      changedFieldNames: [],
      projectName: pivotId,
    }
  }

  const projectName = existingProject.Title

  // Closed project check: Status Completed or CloseDate set
  if (isProjectClosed(existingProject) || !!existingProject.CloseDate) {
    return {
      errors: ['Project is closed. Reopen it on the project page first.'],
      warnings: [],
      changedFields: null,
      changedFieldNames: [],
      projectName,
    }
  }

  // Read editable fields (empty string = not set in this row = keep current)
  const context = getField(row, PROJECT_COL.CONTEXT)
  const objectives = getField(row, PROJECT_COL.OBJECTIVES)
  const category = getField(row, PROJECT_COL.CATEGORY)
  const subCategory = getField(row, PROJECT_COL.SUB_CATEGORY)
  const techProject = getField(row, PROJECT_COL.TECH_PROJECT)
  const techPhase = getField(row, PROJECT_COL.TECH_PHASE)
  const startDateRaw = row[Object.keys(row).find(k => k.trim().toLowerCase() === PROJECT_COL.START_DATE) || '']
  const endDateRaw = row[Object.keys(row).find(k => k.trim().toLowerCase() === PROJECT_COL.END_DATE) || '']
  const gdpr = getField(row, PROJECT_COL.GDPR)
  const businessLine = getField(row, PROJECT_COL.BUSINESS_LINE)
  const product = getField(row, PROJECT_COL.PRODUCT)
  const sponsorsRaw = getField(row, PROJECT_COL.SPONSORS)
  const stakeholdersRaw = getField(row, PROJECT_COL.STAKEHOLDERS)
  const spocEmail = getField(row, PROJECT_COL.SPOC)
  const status = getField(row, PROJECT_COL.STATUS)

  // Validate status when present
  if (status) {
    if (status === PROJECT_STATUS_COMPLETED) {
      errors.push('Close projects on the project page')
    } else if (!ctx.validStatuses.includes(status)) {
      errors.push(`Status "${status}" is not valid. See Lists sheet.`)
    }
  }

  // Validate category when present
  if (category && ctx.projectTypes.length > 0 && !ctx.projectTypes.includes(category)) {
    errors.push(`Category "${category}" is not in the allowed list. See Lists sheet.`)
  }

  // Validate dates when present
  const startDate = startDateRaw ? normalizeDate(startDateRaw) : ''
  if (startDateRaw && !startDate) {
    errors.push('Start date must be YYYY-MM-DD')
  }
  const endDate = endDateRaw ? normalizeDate(endDateRaw) : ''
  if (endDateRaw && !endDate) {
    errors.push('Expected end date must be YYYY-MM-DD')
  }

  // End not before start -- use merged (new or current) values
  const resolvedStart = startDate || existingProject.StartDate || ''
  const resolvedEnd = endDate || existingProject.ExpectedEndDate || ''
  if (resolvedStart && resolvedEnd && resolvedEnd < resolvedStart) {
    errors.push('Expected end date must not be before start date')
  }

  // Validate GDPR when present
  if (gdpr && !GDPR_CLASSIFICATIONS.includes(gdpr)) {
    errors.push(`GDPR classification "${gdpr}" is not valid. See Lists sheet.`)
  }

  if (errors.length > 0) {
    return { errors, warnings, changedFields: null, changedFieldNames: [], projectName }
  }

  // Resolve people (already in cache from batch resolution)
  const resolveOrError = (email) => {
    if (!email) return null
    const identity = ctx.emailCache.get(email.toLowerCase())
    if (!identity) errors.push(`Email "${email}" could not be resolved to a known user`)
    return identity || null
  }

  const sponsorEmails = splitEmails(sponsorsRaw)
  const stakeholderEmails = splitEmails(stakeholdersRaw)
  const sponsorIdentities = sponsorEmails.length > 0
    ? sponsorEmails.map(e => resolveOrError(e)).filter(Boolean)
    : null
  const stakeholderIdentities = stakeholderEmails.length > 0
    ? stakeholderEmails.map(e => resolveOrError(e)).filter(Boolean)
    : null

  let spocIdentity = null
  if (spocEmail) {
    if (existingProject.Role !== 'Contributing') {
      warnings.push('SPOC ignored: project is not Contributing')
    } else {
      spocIdentity = resolveOrError(spocEmail)
    }
  }

  if (errors.length > 0) {
    return { errors, warnings, changedFields: null, changedFieldNames: [], projectName }
  }

  // Locked columns: warn when the row has a value that differs from the current
  const lockedWarnings = []

  const roleCellVal = getField(row, PROJECT_COL.ROLE)
  if (roleCellVal && roleCellVal !== existingProject.Role) lockedWarnings.push('Role')

  const nameCellVal = getField(row, PROJECT_COL.NAME)
  if (nameCellVal && nameCellVal !== existingProject.Title) lockedWarnings.push('Project name')

  const pmEmailCellVal = getField(row, PROJECT_COL.PM)
  const existingPmEmail = (existingProject.ProjectManagerEmail || '').toLowerCase()
  if (pmEmailCellVal && pmEmailCellVal.toLowerCase() !== existingPmEmail) lockedWarnings.push('Project manager')

  const p4pPmEmailCellVal = getField(row, PROJECT_COL.P4P_PM)
  const existingP4pPmEmail = (existingProject.P4PPMEmail || '').toLowerCase()
  if (p4pPmEmailCellVal && p4pPmEmailCellVal.toLowerCase() !== existingP4pPmEmail) lockedWarnings.push('P4P PM')

  const pmMembersRaw = getField(row, PROJECT_COL.PM_MEMBERS)
  if (pmMembersRaw) {
    const newPmEmails = splitEmails(pmMembersRaw).map(e => e.toLowerCase()).sort().join(';')
    const existingPmEmails = splitEmails(existingProject.PMMembersEmail || '').map(e => e.toLowerCase()).sort().join(';')
    if (newPmEmails !== existingPmEmails) lockedWarnings.push('PM members')
  }

  const accessLevelCellVal = getField(row, PROJECT_COL.ACCESS_LEVEL)
  if (accessLevelCellVal && accessLevelCellVal !== (existingProject.AccessLevel || '')) lockedWarnings.push('Access level')

  const pmScopeCellVal = getField(row, PROJECT_COL.PM_SCOPE)
  if (pmScopeCellVal && pmScopeCellVal !== (existingProject.PMScope || '')) lockedWarnings.push('PM scope')

  const umbrellaCellVal = getField(row, PROJECT_COL.UMBRELLA)
  if (umbrellaCellVal) {
    const existingUmbrellaName = existingProject.UmbrellaProgram || ''
    const existingLinkedUuid = typeof existingProject.LinkedPrograms === 'string'
      ? existingProject.LinkedPrograms.split(';')[0].trim()
      : ''
    const matchesName = umbrellaCellVal === existingUmbrellaName
    const matchesUuid = umbrellaCellVal === existingLinkedUuid
    if (!matchesName && !matchesUuid) lockedWarnings.push('Umbrella')
  }

  if (lockedWarnings.length > 0) {
    warnings.push(`Not changed by import (edit on the project page): ${lockedWarnings.join(', ')}`)
  }

  // Build diff: only fields whose new value differs from the current
  const changedFields = {}
  const changedFieldNames = []

  if (context && context !== (existingProject.Context || '')) {
    changedFields.context = context
    changedFieldNames.push('Context')
  }
  if (objectives && objectives !== (existingProject.Objectives || '')) {
    changedFields.objectives = objectives
    changedFieldNames.push('Objectives')
  }
  if (category && category !== (existingProject.ProjectType || '')) {
    changedFields.projectType = category
    changedFieldNames.push('Category')
  }
  if (subCategory && subCategory !== (existingProject.SubCategory || '')) {
    changedFields.subCategory = subCategory
    changedFieldNames.push('Sub category')
  }

  const effectiveCategory = category || existingProject.ProjectType || ''
  if (effectiveCategory === 'Tech') {
    if (techProject && techProject !== (existingProject.TechProject || '')) {
      changedFields.techProject = techProject
      changedFieldNames.push('Tech project')
    }
    if (techPhase && techPhase !== (existingProject.TechPhase || '')) {
      changedFields.techPhase = techPhase
      changedFieldNames.push('Tech phase')
    }
  }

  if (startDate && startDate !== (existingProject.StartDate || '')) {
    changedFields.startDate = startDate
    changedFieldNames.push('Start date')
  }
  if (endDate && endDate !== (existingProject.ExpectedEndDate || '')) {
    changedFields.expectedEndDate = endDate
    changedFieldNames.push('Expected end date')
  }
  if (gdpr && gdpr !== (existingProject.GDPRClassification || '')) {
    changedFields.gdprClassification = gdpr
    changedFieldNames.push('GDPR classification')
  }
  if (businessLine && businessLine !== (existingProject.BusinessLine || '')) {
    changedFields.businessLine = businessLine
    changedFieldNames.push('Business line')
  }
  if (product && product !== (existingProject.Product || '')) {
    changedFields.product = product
    changedFieldNames.push('Product')
  }

  if (sponsorIdentities !== null) {
    const newEmails = sponsorIdentities.map(i => i.email.toLowerCase()).sort().join(';')
    const existingEmails = extractEmailList(existingProject.Sponsor).sort().join(';')
    if (newEmails !== existingEmails) {
      changedFields.sponsors = sponsorIdentities
      changedFieldNames.push('Sponsors')
    }
  }

  if (stakeholderIdentities !== null) {
    const newEmails = stakeholderIdentities.map(i => i.email.toLowerCase()).sort().join(';')
    const existingEmails = extractEmailList(existingProject.Stakeholders).sort().join(';')
    if (newEmails !== existingEmails) {
      changedFields.stakeholders = stakeholderIdentities
      changedFieldNames.push('Stakeholders')
    }
  }

  if (spocIdentity) {
    const existingSpocEmail = (existingProject.SPOCEmail || '').toLowerCase()
    if (spocIdentity.email.toLowerCase() !== existingSpocEmail) {
      changedFields.spoc = spocIdentity
      changedFieldNames.push('SPOC')
    }
  }

  if (status && status !== (existingProject.Status || '')) {
    changedFields.status = status
    changedFieldNames.push('Status')
  }

  return {
    errors: [],
    warnings,
    changedFields: changedFieldNames.length > 0 ? changedFields : null,
    changedFieldNames,
    projectName,
  }
}

/**
 * Validate a single project row.
 * Returns null when valid, or an error message string when invalid.
 * Also returns a resolved `fields` object when valid.
 *
 * @param {Record<string, unknown>} row
 * @param {number} rowNum - 1-based row number including header (data row starts at 2)
 * @param {object} ctx - Validation context
 * @returns {{ errors: string[], fields: object|null }}
 */
function validateProjectRow(row, rowNum, ctx) {
  const errors = []

  const role = getField(row, PROJECT_COL.ROLE)
  const name = getField(row, PROJECT_COL.NAME)
  const pmEmail = getField(row, PROJECT_COL.PM)
  const category = getField(row, PROJECT_COL.CATEGORY)
  const startDateRaw = row[Object.keys(row).find(k => k.trim().toLowerCase() === PROJECT_COL.START_DATE) || '']
  const endDateRaw = row[Object.keys(row).find(k => k.trim().toLowerCase() === PROJECT_COL.END_DATE) || '']
  const accessLevel = getField(row, PROJECT_COL.ACCESS_LEVEL)
  const gdpr = getField(row, PROJECT_COL.GDPR)
  const status = getField(row, PROJECT_COL.STATUS)
  const pmScope = getField(row, PROJECT_COL.PM_SCOPE)
  const p4pPmEmail = getField(row, PROJECT_COL.P4P_PM)
  const spocEmail = getField(row, PROJECT_COL.SPOC)
  const umbrellaRef = getField(row, PROJECT_COL.UMBRELLA)
  const sponsorEmails = splitEmails(getField(row, PROJECT_COL.SPONSORS))
  const stakeholderEmails = splitEmails(getField(row, PROJECT_COL.STAKEHOLDERS))
  const pmMemberEmails = splitEmails(getField(row, PROJECT_COL.PM_MEMBERS))
  const context = getField(row, PROJECT_COL.CONTEXT)
  const objectives = getField(row, PROJECT_COL.OBJECTIVES)
  const businessLine = getField(row, PROJECT_COL.BUSINESS_LINE)
  const product = getField(row, PROJECT_COL.PRODUCT)
  const subCategory = getField(row, PROJECT_COL.SUB_CATEGORY)
  const techProject = getField(row, PROJECT_COL.TECH_PROJECT)
  const techPhase = getField(row, PROJECT_COL.TECH_PHASE)

  const isLeading = role === 'Leading'
  const isContributing = role === 'Contributing'

  // Required for all roles
  if (!role) {
    errors.push('Missing mandatory field: Role')
  } else if (!['Leading', 'Contributing'].includes(role)) {
    errors.push(`Role must be "Leading" or "Contributing" (got "${role}")`)
  }
  if (!name) errors.push('Missing mandatory field: Project name')
  if (!category) errors.push('Missing mandatory field: Category')

  const startDate = normalizeDate(startDateRaw)
  if (!startDate) {
    errors.push('Missing mandatory field: Start date (must be YYYY-MM-DD)')
  }

  if (!status) {
    errors.push('Missing mandatory field: Status')
  } else if (!ctx.validStatuses.includes(status)) {
    errors.push(`Status "${status}" is not valid. See Lists sheet.`)
  }

  if (!pmScope) {
    errors.push('Missing mandatory field: PM scope')
  } else if (!ctx.pmScopeOptions.includes(pmScope)) {
    errors.push(`PM scope "${pmScope}" is not recognised. See Lists sheet.`)
  }

  // Validate category
  if (category && ctx.projectTypes.length > 0 && !ctx.projectTypes.includes(category)) {
    errors.push(`Category "${category}" is not in the allowed list. See Lists sheet.`)
  }

  // Leading-only required fields
  if (isLeading) {
    if (!pmEmail) errors.push('Missing mandatory field: Project manager (required for Leading projects)')
    const endDate = normalizeDate(endDateRaw)
    if (!endDate) errors.push('Missing mandatory field: Expected end date (required for Leading projects, must be YYYY-MM-DD)')
    if (!accessLevel) {
      errors.push('Missing mandatory field: Access level (required for Leading projects)')
    } else if (!ACCESS_LEVELS.includes(accessLevel)) {
      errors.push(`Access level "${accessLevel}" is not valid. Use: ${ACCESS_LEVELS.join(', ')}`)
    }
    if (!gdpr) {
      errors.push('Missing mandatory field: GDPR classification (required for Leading projects)')
    } else if (!GDPR_CLASSIFICATIONS.includes(gdpr)) {
      errors.push(`GDPR classification "${gdpr}" is not valid. See Lists sheet.`)
    }
    if (startDate) {
      const endDate = normalizeDate(endDateRaw)
      if (endDate && endDate < startDate) {
        errors.push('Expected end date must not be before start date')
      }
    }
  }

  // Contributing-only required field
  if (isContributing && !p4pPmEmail) {
    errors.push('Missing mandatory field: P4P PM email (required for Contributing projects)')
  }

  // Duplicate title check: existing platform projects
  if (name && ctx.existingTitleSet.has(name.toLowerCase())) {
    errors.push(`A project named "${name}" already exists on the platform`)
  }
  // Duplicate title check: other rows in this file
  if (name && ctx.newProjectsTitleMap.has(name.toLowerCase())) {
    errors.push(`"${name}" appears more than once in this file`)
  }

  if (errors.length > 0) return { errors, fields: null }

  // Resolve people (already resolved in cache)
  const resolveOrError = (email) => {
    if (!email) return null
    const identity = ctx.emailCache.get(email.toLowerCase())
    if (!identity) errors.push(`Email "${email}" could not be resolved to a known user`)
    return identity || null
  }

  const pmIdentity = isLeading ? resolveOrError(pmEmail) : null
  const p4pPmIdentity = isContributing ? resolveOrError(p4pPmEmail) : null
  const spocIdentity = spocEmail ? resolveOrError(spocEmail) : null
  const sponsorIdentities = sponsorEmails.map(e => resolveOrError(e)).filter(Boolean)
  const stakeholderIdentities = stakeholderEmails.map(e => resolveOrError(e)).filter(Boolean)
  const pmMemberIdentities = pmMemberEmails.map(e => resolveOrError(e)).filter(Boolean)

  if (errors.length > 0) return { errors, fields: null }

  // PM Members must be P4P scope members
  for (const email of pmMemberEmails) {
    if (!ctx.p4pMemberEmailSet.has(email.toLowerCase())) {
      errors.push(`PM member "${email}" is not a P4P scope member`)
    }
  }

  if (errors.length > 0) return { errors, fields: null }

  // Umbrella resolution
  let umbrellaLabel = ''
  let linkedProgramsUuid = ''
  if (umbrellaRef) {
    const resolved = resolveUmbrellaRef(umbrellaRef, ctx)
    if (!resolved) {
      errors.push(`Umbrella "${umbrellaRef}" does not match any known project or program (use Pivot ID or exact name)`)
    } else if (resolved === 'ambiguous') {
      errors.push(`Umbrella "${umbrellaRef}" matches multiple items. Use the Pivot ID from the Existing Projects sheet.`)
    } else {
      umbrellaLabel = resolved.label
      linkedProgramsUuid = resolved.uuid
    }
  }

  if (errors.length > 0) return { errors, fields: null }

  const endDate = isLeading ? normalizeDate(endDateRaw) : ''
  return {
    errors: [],
    fields: {
      role,
      projectName: name,
      startDate,
      expectedEndDate: endDate,
      projectType: category,
      subCategory,
      techProject,
      techPhase,
      status,
      pmScope,
      context,
      objectives,
      businessLine,
      product,
      sponsors: sponsorIdentities,
      stakeholders: stakeholderIdentities,
      pmMembers: pmMemberIdentities,
      accessLevel: isLeading ? (accessLevel || 'Internal') : 'Internal',
      gdprClassification: gdpr,
      umbrellaLabel,
      linkedProgramsUuid,
      projectManager: pmIdentity || undefined,
      p4pPm: p4pPmIdentity || undefined,
      spoc: spocIdentity || undefined,
    },
  }
}

/**
 * Validate a single update row.
 * Returns { errors, fields } where fields is null when errors exist.
 *
 * @param {Record<string, unknown>} row
 * @param {number} rowNum
 * @param {object} ctx
 * @returns {{ errors: string[], fields: object|null }}
 */
function validateUpdateRow(row, rowNum, ctx) {
  const errors = []

  const projectRef = getField(row, UPDATE_COL.PROJECT)
  const dateRaw = row[Object.keys(row).find(k => k.trim().toLowerCase() === UPDATE_COL.DATE) || '']
  const title = getField(row, UPDATE_COL.TITLE)
  const tag = getField(row, UPDATE_COL.TAG)
  const description = getField(row, UPDATE_COL.DESCRIPTION)
  const authorEmail = getField(row, UPDATE_COL.AUTHOR)

  if (!projectRef) errors.push('Missing mandatory field: Project')
  if (!description) errors.push('Missing mandatory field: Description')

  const updateDate = normalizeDate(dateRaw) || new Date().toISOString().split('T')[0]

  if (!UPDATE_TAG_OPTIONS.includes(tag) && tag !== '') {
    errors.push(`Tag "${tag}" is not valid. Use: ${UPDATE_TAG_OPTIONS.join(', ')}`)
  }

  if (errors.length > 0) return { errors, fields: null }

  // Resolve project reference
  const targetProject = resolveProjectRef(projectRef, ctx)
  if (!targetProject) {
    errors.push(`Project "${projectRef}" not found. Use Pivot ID or exact project name.`)
    return { errors, fields: null }
  }
  if (targetProject === 'ambiguous') {
    errors.push(`"${projectRef}" matches multiple projects. Use the Pivot ID from the Existing Projects sheet.`)
    return { errors, fields: null }
  }

  // Resolve author
  let authorIdentity = ctx.adminIdentity
  if (authorEmail) {
    const resolved = ctx.emailCache.get(authorEmail.toLowerCase())
    if (!resolved) {
      errors.push(`Author email "${authorEmail}" could not be resolved to a known user`)
      return { errors, fields: null }
    }
    authorIdentity = resolved
  }

  const resolvedTitle = title || getMondayLabel(updateDate)
  const resolvedTag = UPDATE_TAG_OPTIONS.includes(tag) ? tag : 'Update'

  return {
    errors: [],
    fields: {
      projectUuid: targetProject.uuid,
      updateDate,
      title: resolvedTitle,
      tag: resolvedTag,
      description,
      submittedBy: authorIdentity,
    },
  }
}

// ---------------------------------------------------------------------------
// Umbrella + project reference resolution
// ---------------------------------------------------------------------------

/**
 * Resolve an umbrella reference (UUID or exact name) against existing projects + programs.
 * Returns null when not found, 'ambiguous' when multiple titles match, or
 * { label: string, uuid: string } when resolved.
 *
 * @param {string} ref
 * @param {object} ctx
 * @returns {{ label: string, uuid: string }|'ambiguous'|null}
 */
function resolveUmbrellaRef(ref, ctx) {
  if (!ref) return null
  const refLower = ref.toLowerCase()

  // Try exact UUID match against projects
  const projByUuid = ctx.existingProjects.find(p => p.UUID === ref)
  if (projByUuid) return { label: projByUuid.Title, uuid: projByUuid.UUID }

  // Try exact UUID match against programs
  const progByUuid = ctx.existingPrograms.find(p => p.UUID === ref)
  if (progByUuid) return { label: progByUuid.Title, uuid: progByUuid.UUID }

  // Try exact title match (case-insensitive) against projects
  const projsByTitle = ctx.existingProjects.filter(p => p.Title && p.Title.toLowerCase() === refLower)
  // Try exact title match against programs
  const progsByTitle = ctx.existingPrograms.filter(p => p.Title && p.Title.toLowerCase() === refLower)

  const allMatches = [...projsByTitle, ...progsByTitle]
  if (allMatches.length === 0) return null
  if (allMatches.length > 1) return 'ambiguous'
  const match = allMatches[0]
  return { label: match.Title, uuid: match.UUID }
}

/**
 * Resolve a project reference (UUID or exact name) against existing projects
 * and projects created by this import file (from ctx.newProjectsMap).
 *
 * @param {string} ref
 * @param {object} ctx
 * @returns {{ uuid: string }|'ambiguous'|null}
 */
function resolveProjectRef(ref, ctx) {
  if (!ref) return null
  const refLower = ref.toLowerCase()

  // Check projects created by this import file first (by UUID or title)
  if (ctx.newProjectsMap.has(ref)) return { uuid: ctx.newProjectsMap.get(ref) }
  for (const [title, uuid] of ctx.newProjectsTitleMap) {
    if (title === refLower) return { uuid }
  }

  // Check existing projects (UUID)
  const byUuid = ctx.existingProjects.find(p => p.UUID === ref)
  if (byUuid) return { uuid: byUuid.UUID }

  // Check existing projects (exact title, case-insensitive)
  const byTitle = ctx.existingProjects.filter(p => p.Title && p.Title.toLowerCase() === refLower)
  if (byTitle.length === 1) return { uuid: byTitle[0].UUID }
  if (byTitle.length > 1) return 'ambiguous'

  return null
}

// ---------------------------------------------------------------------------
// Main validator
// ---------------------------------------------------------------------------

/**
 * Validate all project and update rows from a parsed import file.
 *
 * Email resolution is batched before row validation so AD is only queried once
 * per unique email regardless of how many rows reference it.
 *
 * Returns:
 * - previewRows: flat list of all rows with { sheet, rowNum, name, status, message }
 * - validProjectRows: fully validated project field objects, in row order
 * - validUpdateRows: fully validated update field objects, in row order
 * - hasErrors: true when any row has errors
 *
 * @param {object} opts
 * @param {Record<string, unknown>[]} opts.projectRows - Parsed Projects sheet rows
 * @param {Record<string, unknown>[]} opts.updateRows - Parsed Updates sheet rows
 * @param {object} opts.defs - Loaded definitions Map
 * @param {object[]} opts.scopeItems - Active scope items
 * @param {string} opts.p4pScopeTitle - P4P scope title constant
 * @param {object[]} opts.existingProjects - All accessible SP projects
 * @param {object[]} opts.existingPrograms - All accessible SP programs
 * @param {Array<{ label: string, value: { email: string, displayName: string } }>} opts.platformMemberOptions
 * @param {{ email: string, displayName: string }} opts.adminIdentity - Uploading admin identity
 * @returns {Promise<{ previewRows, validProjectRows, validUpdateProjectRows, validUpdateRows, hasErrors, createCount, updateCount, unchangedCount, fileErrors }>}
 */
export async function validateImportFile(opts) {
  const {
    projectRows,
    updateRows,
    defs,
    scopeItems,
    p4pScopeTitle,
    existingProjects,
    existingPrograms,
    platformMemberOptions,
    adminIdentity,
  } = opts

  const projectTypes = defs.get('ProjectTypes') || []
  const rawStatuses = defs.get('ProjectStatuses') || []
  const validStatuses = rawStatuses.filter(s => s !== PROJECT_STATUS_COMPLETED)
  const pmScopeOptions = scopeItems.map(s => s.Title)

  // ---------------------------------------------------------------------------
  // Header validation: check mandatory columns exist before row validation
  // ---------------------------------------------------------------------------
  const fileErrors = []

  const mandatoryProjectCols = [
    PROJECT_COL.ROLE,
    PROJECT_COL.NAME,
    PROJECT_COL.CATEGORY,
    PROJECT_COL.START_DATE,
    PROJECT_COL.STATUS,
    PROJECT_COL.PM_SCOPE,
  ]
  const mandatoryUpdateCols = [
    UPDATE_COL.PROJECT,
    UPDATE_COL.DESCRIPTION,
  ]

  // Skip row validation for a sheet when its headers are missing
  let projectRowsToValidate = projectRows
  let updateRowsToValidate = updateRows

  if (projectRows.length > 0) {
    const firstProjectRow = projectRows[0]
    const projectKeys = Object.keys(firstProjectRow).map(k => k.trim().toLowerCase())
    for (const colKey of mandatoryProjectCols) {
      if (!projectKeys.includes(colKey)) {
        fileErrors.push({ sheet: 'Projects', rowNum: '-', name: '', status: 'Error', message: `The Projects sheet does not match the Pivot template (missing column: ${colKey})` })
      }
    }
    if (fileErrors.some(e => e.sheet === 'Projects')) {
      projectRowsToValidate = []
    }
  }

  if (updateRows.length > 0) {
    const firstUpdateRow = updateRows[0]
    const updateKeys = Object.keys(firstUpdateRow).map(k => k.trim().toLowerCase())
    for (const colKey of mandatoryUpdateCols) {
      if (!updateKeys.includes(colKey)) {
        fileErrors.push({ sheet: 'Updates', rowNum: '-', name: '', status: 'Error', message: `The Updates sheet does not match the Pivot template (missing column: ${colKey})` })
      }
    }
    if (fileErrors.some(e => e.sheet === 'Updates')) {
      updateRowsToValidate = []
    }
  }

  const memberMap = buildPlatformMemberMap(platformMemberOptions)
  const p4pMemberEmailSet = buildP4PMemberEmailSet(scopeItems, p4pScopeTitle)

  // Collect all unique emails from both sheets for batch resolution
  const allEmails = new Set()
  for (const row of projectRowsToValidate) {
    const emails = [
      getField(row, PROJECT_COL.PM),
      getField(row, PROJECT_COL.P4P_PM),
      getField(row, PROJECT_COL.SPOC),
      ...splitEmails(getField(row, PROJECT_COL.SPONSORS)),
      ...splitEmails(getField(row, PROJECT_COL.STAKEHOLDERS)),
      ...splitEmails(getField(row, PROJECT_COL.PM_MEMBERS)),
    ]
    for (const e of emails) if (e) allEmails.add(e.toLowerCase())
  }
  for (const row of updateRowsToValidate) {
    const e = getField(row, UPDATE_COL.AUTHOR)
    if (e) allEmails.add(e.toLowerCase())
  }

  const emailCache = await batchResolveEmails([...allEmails], memberMap)

  // Build set of existing project titles (lowercase) for duplicate detection
  const existingTitleSet = new Set((existingProjects || []).map(p => p.Title && p.Title.toLowerCase()).filter(Boolean))

  // Maps for new projects created by this file (uuid -> uuid, title-lower -> uuid)
  const newProjectsMap = new Map()
  const newProjectsTitleMap = new Map()

  // Set of Pivot IDs already seen in this file (for duplicate-update detection)
  const updateProjectUuidSet = new Set()

  const ctx = {
    projectTypes,
    validStatuses,
    pmScopeOptions,
    memberMap,
    p4pMemberEmailSet,
    emailCache,
    existingTitleSet,
    existingProjects: existingProjects || [],
    existingPrograms: existingPrograms || [],
    newProjectsMap,
    newProjectsTitleMap,
    updateProjectUuidSet,
    adminIdentity,
  }

  const previewRows = []
  const validProjectRows = []
  const validUpdateProjectRows = []
  const validUpdateRows = []
  let hasErrors = false
  let createCount = 0
  let updateCount = 0
  let unchangedCount = 0

  // Validate project rows
  for (let i = 0; i < projectRowsToValidate.length; i++) {
    const row = projectRowsToValidate[i]
    const rowNum = i + 2 // row 1 = header
    const pivotId = getField(row, PROJECT_COL.PIVOT_ID)
    const role = getField(row, PROJECT_COL.ROLE)
    const name = getField(row, PROJECT_COL.NAME)

    if (pivotId) {
      // UPDATE mode: Pivot ID identifies an existing project to update
      if (updateProjectUuidSet.has(pivotId)) {
        hasErrors = true
        previewRows.push({ sheet: 'Projects', rowNum, name: pivotId, status: 'Error', message: `Pivot ID ${pivotId} appears more than once in this file` })
        continue
      }
      updateProjectUuidSet.add(pivotId)

      const { errors, warnings, changedFields, changedFieldNames, projectName } =
        validateProjectUpdateRow(row, rowNum, pivotId, ctx)

      if (errors.length > 0) {
        hasErrors = true
        previewRows.push({ sheet: 'Projects', rowNum, name: projectName, status: 'Error', message: errors.join('; ') })
      } else if (!changedFields) {
        unchangedCount++
        const warningText = warnings.length > 0 ? warnings.join('; ') : ''
        previewRows.push({ sheet: 'Projects', rowNum, name: projectName, status: 'No changes', message: warningText })
      } else {
        updateCount++
        const changeDesc = `Will update: ${changedFieldNames.join(', ')}`
        const warningText = warnings.length > 0 ? `. ${warnings.join('; ')}` : ''
        previewRows.push({ sheet: 'Projects', rowNum, name: projectName, status: 'Update', message: `${changeDesc}${warningText}` })
        const existingProject = (existingProjects || []).find(p => p.UUID === pivotId)
        validUpdateProjectRows.push({ rowNum, fields: changedFields, projectName, existingProject })
      }
    } else {
      // CREATE mode: no Pivot ID -- validate as new project (existing logic)
      // Skip example/annotation rows
      if (!['Leading', 'Contributing'].includes(role)) {
        if (role) {
          const msg = `Row skipped: Role "${role}" is not "Leading" or "Contributing"`
          previewRows.push({ sheet: 'Projects', rowNum, name: name || '(no name)', status: 'Skipped', message: msg })
        }
        continue
      }

      const { errors, fields } = validateProjectRow(row, rowNum, ctx)
      if (errors.length > 0) {
        hasErrors = true
        previewRows.push({ sheet: 'Projects', rowNum, name: name || '(no name)', status: 'Error', message: errors.join('; ') })
      } else {
        createCount++
        // Track new project title + placeholder UUID so update rows can reference it.
        // The actual UUID is generated by buildProjectPayload at write time, not here.
        // We use a placeholder '_pending_<i>' that is replaced after project creation.
        const placeholderKey = `_pending_project_${i}`
        newProjectsMap.set(placeholderKey, placeholderKey)
        newProjectsTitleMap.set(fields.projectName.toLowerCase(), placeholderKey)
        previewRows.push({ sheet: 'Projects', rowNum, name: name, status: 'Ready', message: '' })
        validProjectRows.push({ rowNum, fields, placeholderKey })
      }
    }
  }

  // Validate update rows (skip [EXAMPLE] rows)
  for (let i = 0; i < updateRowsToValidate.length; i++) {
    const row = updateRowsToValidate[i]
    const rowNum = i + 2
    const projectRef = getField(row, UPDATE_COL.PROJECT)
    const description = getField(row, UPDATE_COL.DESCRIPTION)

    if (!projectRef) {
      // Completely empty row or example row - skip silently
      if (!description && !getField(row, UPDATE_COL.TITLE)) continue
      // Has some content but missing project
    }

    // Skip [EXAMPLE] rows
    if (projectRef && projectRef.startsWith('[')) {
      previewRows.push({ sheet: 'Updates', rowNum, name: projectRef, status: 'Skipped', message: 'Example row skipped' })
      continue
    }

    const { errors, fields } = validateUpdateRow(row, rowNum, ctx)
    if (errors.length > 0) {
      hasErrors = true
      previewRows.push({ sheet: 'Updates', rowNum, name: projectRef || '(no project)', status: 'Error', message: errors.join('; ') })
    } else {
      previewRows.push({ sheet: 'Updates', rowNum, name: projectRef, status: 'Ready', message: '' })
      validUpdateRows.push({ rowNum, fields })
    }
  }

  return { previewRows, validProjectRows, validUpdateProjectRows, validUpdateRows, hasErrors, createCount, updateCount, unchangedCount, fileErrors }
}
