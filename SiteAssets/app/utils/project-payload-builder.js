import { generateStructuredId } from './id-generator.js'

/**
 * Build a Projects list item payload ready for siteApi.list(...).createItem().
 *
 * Shared by projects/new/route.js (wizard submit) and the Excel import feature.
 * All field values must be fully resolved before calling this function:
 *   - User fields must be UserIdentity objects { email, displayName }
 *   - ComboBox string fields must be plain strings (not { label, value } wrappers)
 *   - Dates must be ISO strings (YYYY-MM-DD)
 *
 * @param {object} opts
 * @param {'Leading'|'Contributing'} opts.role
 * @param {string} opts.projectName
 * @param {string} opts.startDate - ISO date string (YYYY-MM-DD)
 * @param {string} [opts.expectedEndDate]
 * @param {string} opts.projectType - Category plain string value
 * @param {string} [opts.subCategory]
 * @param {string} [opts.techProject]
 * @param {string} [opts.techPhase]
 * @param {string} opts.status
 * @param {string} opts.pmScope
 * @param {string} [opts.context]
 * @param {string} [opts.objectives]
 * @param {string} [opts.businessLine]
 * @param {string} [opts.product]
 * @param {{ email: string, displayName: string }[]} [opts.sponsors]
 * @param {{ email: string, displayName: string }[]} [opts.stakeholders]
 * @param {{ email: string, displayName: string }[]} [opts.pmMembers]
 * @param {string} opts.accessLevel - 'NoRestriction' | 'Internal' | 'Confidential'
 * @param {{ email: string, displayName: string }} opts.submittedBy - Uploading user identity
 * -- Leading-only --
 * @param {{ email: string, displayName: string }} [opts.projectManager]
 * @param {string} [opts.gdprClassification]
 * @param {string} [opts.umbrellaLabel] - Display name without [Program]/[Project] prefix
 * @param {string} [opts.linkedProgramsUuid] - UUID if umbrella resolves to a program or project
 * -- Contributing-only --
 * @param {{ email: string, displayName: string }} [opts.p4pPm]
 * @param {{ email: string, displayName: string }} [opts.spoc]
 * @returns {{ uuid: string, payload: object }}
 */
export function buildProjectPayload(opts) {
  const {
    role,
    projectName,
    startDate,
    expectedEndDate = '',
    projectType,
    subCategory = '',
    techProject = '',
    techPhase = '',
    status,
    pmScope,
    context = '',
    objectives = '',
    businessLine = '',
    product = '',
    sponsors = [],
    stakeholders = [],
    pmMembers = [],
    accessLevel = 'Internal',
    submittedBy,
    // Leading-only
    projectManager,
    gdprClassification = '',
    umbrellaLabel = '',
    linkedProgramsUuid = '',
    // Contributing-only
    p4pPm,
    spoc,
  } = opts

  const uuid = generateStructuredId('PROJ', startDate)

  const resolvedAccessLevel = role === 'Leading' ? (accessLevel || 'Internal') : 'Internal'

  const payload = {
    Title: projectName,
    UUID: uuid,
    Role: role,
    Status: status,
    PMScope: pmScope,
    Context: context,
    Objectives: objectives,
    ProjectType: projectType,
    SubCategory: subCategory,
    StartDate: startDate,
    ExpectedEndDate: expectedEndDate,
    BusinessLine: businessLine,
    Product: product,
    Sponsor: sponsors,
    Stakeholders: stakeholders,
    PMMembers: pmMembers,
    PMMembersEmail: pmMembers.map(ui => ui.email).join(';'),
    SubmittedBy: submittedBy,
    SubmittedByEmail: submittedBy.email,
    AccessLevel: resolvedAccessLevel,
  }

  // Leading-only fields
  if (role === 'Leading') {
    payload.ProjectManager = projectManager || ''
    payload.ProjectManagerEmail = projectManager?.email || ''
    payload.GDPRClassification = gdprClassification
    if (umbrellaLabel) {
      payload.UmbrellaProgram = umbrellaLabel
    }
  }

  // Contributing-only fields
  if (role === 'Contributing') {
    if (p4pPm) {
      payload.P4PPM = p4pPm
      payload.P4PPMEmail = p4pPm.email
    }
    if (spoc) {
      payload.SPOC = spoc
      payload.SPOCEmail = spoc.email
    }
  }

  // LinkedPrograms (any role, any parent type): stores the UUID of the umbrella item
  if (linkedProgramsUuid) {
    payload.LinkedPrograms = linkedProgramsUuid
  }

  // Tech fields: only stored when category is explicitly 'Tech'
  if (projectType === 'Tech') {
    payload.TechProject = techProject
    payload.TechPhase = techPhase
  }

  return { uuid, payload }
}

/**
 * Build a Projects list MERGE payload from a diff of changed fields.
 * Only includes SP field names that are present in changedFields.
 * Locked fields (UUID, Title, Role, ProjectManager, etc.) are never included.
 *
 * changedFields keys (logical) -> SP field names:
 *   context -> Context
 *   objectives -> Objectives
 *   projectType -> ProjectType
 *   subCategory -> SubCategory
 *   techProject -> TechProject
 *   techPhase -> TechPhase
 *   startDate -> StartDate
 *   expectedEndDate -> ExpectedEndDate
 *   gdprClassification -> GDPRClassification
 *   businessLine -> BusinessLine
 *   product -> Product
 *   sponsors -> Sponsor  (UserIdentity[] array -- replaces whole list)
 *   stakeholders -> Stakeholders  (UserIdentity[] array -- replaces whole list)
 *   spoc -> SPOC + SPOCEmail  (only for Contributing projects)
 *   status -> Status
 *
 * @param {object} changedFields
 * @returns {Record<string, unknown>}
 */
export function buildProjectUpdatePayload(changedFields) {
  const payload = {}

  if ('context' in changedFields) payload.Context = changedFields.context
  if ('objectives' in changedFields) payload.Objectives = changedFields.objectives
  if ('projectType' in changedFields) payload.ProjectType = changedFields.projectType
  if ('subCategory' in changedFields) payload.SubCategory = changedFields.subCategory
  if ('techProject' in changedFields) payload.TechProject = changedFields.techProject
  if ('techPhase' in changedFields) payload.TechPhase = changedFields.techPhase
  if ('startDate' in changedFields) payload.StartDate = changedFields.startDate
  if ('expectedEndDate' in changedFields) payload.ExpectedEndDate = changedFields.expectedEndDate
  if ('gdprClassification' in changedFields) payload.GDPRClassification = changedFields.gdprClassification
  if ('businessLine' in changedFields) payload.BusinessLine = changedFields.businessLine
  if ('product' in changedFields) payload.Product = changedFields.product
  if ('sponsors' in changedFields) payload.Sponsor = changedFields.sponsors
  if ('stakeholders' in changedFields) payload.Stakeholders = changedFields.stakeholders
  if ('spoc' in changedFields) {
    payload.SPOC = changedFields.spoc
    payload.SPOCEmail = changedFields.spoc.email
  }
  if ('status' in changedFields) payload.Status = changedFields.status

  return payload
}
