// App identity
export const APP_NAME = 'Pivot'

// List Name Constants

export const LIST_PROJECTS = 'Projects'
export const LIST_PROGRAMS = 'Programs'
export const LIST_PROJECT_UPDATES = 'ProjectUpdates'
export const LIST_PROPOSALS = 'Proposals'
export const LIST_DEFINITIONS = 'Definitions'
export const LIST_SCOPES = 'Scopes'

// Dropdown Datasets
//
// Admin-managed option sets -- ProjectTypes, TechProjects, TechPhases,
// ProjectStatuses, BusinessLines, TargetTypes, TargetValueTypes -- are NOT
// defined here. Admins curate them in the Definitions list; they are loaded at
// runtime via loadDefinitions(siteApi) + defs.get('<Category>'). Never hardcode
// these in constants, comboboxes, detail pages, or search filters.

export const GDPR_CLASSIFICATIONS = [
  'Contact Information (CPD)',
  'Non-sensitive Personal Data: Other Information (OPD)',
  'Sensitive Personal Data (SPD)'
]

/**
 * Fixed descriptions for each GDPR classification option.
 * Keyed by the exact option string from GDPR_CLASSIFICATIONS.
 */
export const GDPR_DESCRIPTIONS = {
  'Contact Information (CPD)': {
    definition: 'Professional and non-personal information of BNPP employees, BNPP clients (B2C context), or vendors/partners (B2B context).',
    subCategories: 'Internal contacts, External contacts.',
    examples: 'Employee name, surname, office email address, office IP address, desk/building location, job title, professional phone number, personal fax number, or personal email address.',
  },
  'Non-sensitive Personal Data: Other Information (OPD)': {
    definition: 'Personal data of individuals that is considered confidential throughout the Group, but is not strictly contact information.',
    subCategories: 'Identification, Signatures/ID documents, Professional life, Personal life, Economic/Financial information, Payment details, Connection data, Location data, Client relationship data, Unnamed administrative ID numbers, Compliance.',
    examples: 'Identifier (client number, contract number), CCTV recordings, Signature/scan of ID documents (e.g., passport, national ID card), Living habits (status, gender, language, nationality, family emergency contacts), Social media, Education/professional training, Home/work details, Income/financial status, Bank information (IBAN/BIC), Staff/client/vendor details, IP addresses, device IDs, or access control lists.',
  },
  'Sensitive Personal Data (SPD)': {
    definition: 'Special categories of personal data as defined in Article 9 of the GDPR, or sensitive payment data pursuant to PCI-DSS. This data is perceived as sensitive or secret by the Group.',
    subCategories: 'Special categories (GDPR Article 9), Sensitive payment data (PCI-DSS).',
    examples: 'Racial or ethnic origin, political opinions, religious or philosophical beliefs, trade union membership, genetic data, biometric data used for identification, health data, sex life or sexual orientation; full card numbers (PAN), card security codes (CVV/CVC), PINs.',
  },
}

export const TARGET_SCOPES = [
  'Global', 'EMEA', 'AMER', 'APAC',
  'France', 'Germany', 'United Kingdom', 'Spain', 'Italy', 'Netherlands',
  'Belgium', 'Luxembourg', 'Switzerland', 'Austria', 'Portugal',
  'Poland', 'Czech Republic', 'Romania', 'Hungary', 'Greece',
  'Sweden', 'Norway', 'Denmark', 'Finland', 'Ireland',
  'United States', 'Canada', 'Brazil', 'Mexico', 'Argentina',
  'China', 'Japan', 'India', 'South Korea', 'Australia',
  'Singapore', 'Hong Kong', 'Taiwan', 'Thailand', 'Malaysia',
  'South Africa', 'Nigeria', 'Egypt', 'Morocco', 'Kenya',
  'UAE', 'Saudi Arabia', 'Turkey', 'Israel', 'Russia'
]

export const ITEM_TYPES = ['Project', 'Program', 'Proposal']

// Group Hierarchy (ordered lowest-to-highest privilege, Admins MUST be last)
export const GROUP_HIERARCHY = [
  { groupTitle: 'Users', groupLabel: 'USER' },
  { groupTitle: 'Admins', groupLabel: 'ADMIN' },
]

// P4P scope: the canonical allocation pool. Queried instead of a SharePoint group.
export const P4P_SCOPE_TITLE = 'P4P'

// ProjectAccess list name
export const LIST_PROJECT_ACCESS = 'ProjectAccess'
export const LIST_ALLOCATIONS = 'Allocations'
export const LIST_DRAFTS = 'Drafts'
export const LIST_USER_PROFILES = 'UserProfiles'

// Query param carrying a draft item Id into create forms ("resume draft" flow).
export const QUERY_PARAM_DRAFT = 'draftId'

// Access levels for projects
export const ACCESS_LEVELS = ['NoRestriction', 'Internal', 'Confidential']

/**
 * Short display labels for the ACCESS_LEVELS values.
 * Used by access badges on project cards and the project detail header.
 * The access-tab uses its own more verbose descriptions; keep this map minimal
 * (card/header space is limited).
 */
export const ACCESS_LEVEL_BADGE_LABELS = {
  NoRestriction: 'No restriction',
  Internal: 'Internal',
  Confidential: 'Confidential',
}

// Project role values (Leading = owns the work; Contributing = P4P-managed support role)
export const PROJECT_ROLES = ['Leading', 'Contributing']

// Access types for delegation records
export const ACCESS_TYPES = ['Contributing', 'Read']

// Project actions (used by canPerformAction)
export const PROJECT_ACTIONS = {
  view: 'view',
  edit: 'edit',
  addUpdate: 'addUpdate',
  delegate: 'delegate',
  changeAccessLevel: 'changeAccessLevel',
}

// Project lifecycle -- terminal status constants
export const PROJECT_STATUS_COMPLETED = 'Completed'
export const PROJECT_STATUS_STOPPED = 'Stopped'
export const PROJECT_STATUS_PIPELINE = 'Pipeline'

// Query param carrying a proposal UUID into projects/new ("validate proposal" flow).
// Router.navigateTo('projects/new', { query: { [QUERY_PARAM_PROPOSAL]: uuid } })
export const QUERY_PARAM_PROPOSAL = 'proposal'

/**
 * Returns true when the project is in the Completed (closed) state.
 * Use this single check everywhere -- never scatter Status string comparisons.
 * @param {{ Status?: string }} project
 * @returns {boolean}
 */
export function isProjectClosed(project) {
  return project.Status === PROJECT_STATUS_COMPLETED
}

/**
 * Default statuses shown in the Capacity Tracker.
 * Pipeline is on by default as a separate "planned" layer.
 * On Hold and Stopped are off by default.
 * Completed stays on so past months remain correct after closure.
 */
export const CAPACITY_DEFAULT_STATUSES = ['In Progress', 'Delayed', 'Completed', 'Pipeline']

/**
 * Statuses treated as "planned" (not yet committed) in the capacity views.
 * Planned work is shown in a lighter, hatched layer, never merged with committed.
 */
export const CAPACITY_PLANNED_STATUSES = ['Pipeline']

/**
 * Allocation NumberInput constraints (percent units, stored as fractions).
 * min: 5%, max: 200%, step: 5% increments. One period may go above 100%
 * (overworked people); anything over 100% is flagged "Over allocated".
 * 200% is a typo guard (user decision 2026-11-30).
 */
export const ALLOCATION_MIN_PERCENT = 5
export const ALLOCATION_MAX_PERCENT = 200
export const ALLOCATION_STEP_PERCENT = 5
