import { CurrentUser } from '../libs/nofbiz/nofbiz.base.js'
import { LIST_PROJECT_ACCESS, P4P_SCOPE_TITLE } from './constants.js'
import { loadScopes } from './scopes.js'

/** Normalise an email string for case-insensitive comparison. */
const normalizeEmail = e => (e || '').trim().toLowerCase()

// Permission matrix: which effective roles can perform which actions.
// Closing/reopening a project is NOT in this map -- it uses canCloseProject()
// because the allowed identities (ADMIN, PM, creator) do not map 1:1 to roles.
const PERMISSION_MAP = {
  owner:        { view: true, edit: true, addUpdate: true, delegate: true, changeAccessLevel: true },
  contributing: { view: true, edit: true, addUpdate: true, delegate: false, changeAccessLevel: false },
  reader:       { view: true, edit: false, addUpdate: false, delegate: false, changeAccessLevel: false },
}

/**
 * Resolve the effective role a user has on a project.
 *
 * Priority order (evaluated in strict sequence):
 * 1. ADMIN group -> 'owner'
 * 2. Direct member: PMMembersEmail includes user OR SubmittedByEmail === user
 *    OR ProjectManagerEmail === user (the designated PM owns the project)
 *    OR P4PPMEmail === user (the P4P PM on Contributing projects) -> 'owner'
 * 3. Delegation on this project: Contributing -> 'contributing'; Read -> 'reader'
 *    (checked BEFORE AccessLevel blocks so delegation overrides Confidential/Internal)
 * 4. Confidential -> null
 * 5. P4P member -> 'reader' for any remaining project regardless of AccessLevel or PMScope
 *    (P4P is the explicit exception: sees everything except Confidential)
 * 6. Internal -> null
 * 7. NoRestriction: has PMScope -> scope member ? 'reader' : null; no PMScope -> 'reader'
 * 8. else -> null
 *
 * @param {object} project - Project record with AccessLevel, PMMembersEmail, SubmittedByEmail
 * @param {string} userEmail - Current user's email
 * @param {'ADMIN'|'USER'|null} siteAccessLevel - User's group label
 * @param {object[]} delegations - ProjectAccess records for this project (filtered by ProjectUUID)
 * @param {Set<string>} [userScopes] - PMScope values the user belongs to
 * @returns {'owner'|'contributing'|'reader'|null}
 */
export function resolveEffectiveRole(project, userEmail, siteAccessLevel, delegations, userScopes = new Set()) {
  // 1. Admin always gets owner
  if (siteAccessLevel === 'ADMIN') return 'owner'

  // 2. Direct member: PMMembers, SubmittedBy, the designated PM, or the P4P PM -> owner
  const email = (userEmail || '').toLowerCase()
  const pmMemberEmails = (project.PMMembersEmail || '').split(';').map(s => s.trim().toLowerCase()).filter(Boolean)
  const projectManagerEmail = normalizeEmail(project.ProjectManagerEmail)
  const p4pPmEmail = normalizeEmail(project.P4PPMEmail)
  if (
    pmMemberEmails.includes(email) ||
    (project.SubmittedByEmail && project.SubmittedByEmail.toLowerCase() === email) ||
    (projectManagerEmail && projectManagerEmail === email) ||
    (p4pPmEmail && p4pPmEmail === email)
  ) {
    return 'owner'
  }

  // 3. Delegations (evaluated before AccessLevel blocks — delegation overrides Confidential/Internal)
  const userDelegations = delegations.filter(
    d => d.UserEmail && d.UserEmail.toLowerCase() === email
  )
  if (userDelegations.some(d => d.AccessType === 'Contributing')) return 'contributing'
  if (userDelegations.some(d => d.AccessType === 'Read')) return 'reader'

  // 4. Confidential blocks all remaining non-delegates
  if (project.AccessLevel === 'Confidential') return null

  // 5. P4P member -> reader (exception: P4P sees every non-Confidential project
  //    regardless of AccessLevel or PMScope -- must come before the Internal block)
  if (userScopes.has(P4P_SCOPE_TITLE)) return 'reader'

  // 6. Internal blocks all remaining non-delegates and non-P4P members
  if (project.AccessLevel === 'Internal') return null

  // 7. NoRestriction: scope gates visibility when the project has a PMScope tag
  if (project.AccessLevel === 'NoRestriction') {
    const projectHasScope = !!(project.PMScope && String(project.PMScope).trim())
    if (projectHasScope) {
      return userScopes.has(project.PMScope) ? 'reader' : null
    }
    return 'reader'
  }

  return null
}

/**
 * Determine if the current user may close or reopen a project.
 *
 * Allowed identities: site ADMIN, the designated Project Manager
 * (ProjectManagerEmail), the project creator (SubmittedByEmail), or the
 * P4P PM (P4PPMEmail) on Contributing projects.
 * PM Members who happen to have the 'owner' effective role are NOT
 * allowed to close -- that right is reserved to the four identities above.
 *
 * Reopening is ADMIN-only and must be gated separately by callers
 * (check `siteAccessLevel === 'ADMIN'`).
 *
 * @param {object} project - Project record
 * @param {string} userEmail - Current user's email
 * @param {'ADMIN'|'USER'|null} siteAccessLevel - User's site group label
 * @returns {boolean}
 */
export function canCloseProject(project, userEmail, siteAccessLevel) {
  if (siteAccessLevel === 'ADMIN') return true
  const email = (userEmail || '').toLowerCase()
  const projectManagerEmail = normalizeEmail(project.ProjectManagerEmail)
  const submittedByEmail = normalizeEmail(project.SubmittedByEmail)
  const p4pPmEmail = normalizeEmail(project.P4PPMEmail)
  return (!!projectManagerEmail && projectManagerEmail === email) ||
    (!!submittedByEmail && submittedByEmail === email) ||
    (!!p4pPmEmail && p4pPmEmail === email)
}

/**
 * Determine if the current user may delete a project.
 * Delete uses the same identity check as close: ADMIN, designated PM, or creator.
 * PM Members with 'owner' role are excluded -- identical restriction to canCloseProject.
 *
 * @param {object} project - Project record
 * @param {string} userEmail - Current user's email
 * @param {'ADMIN'|'USER'|null} siteAccessLevel - User's site group label
 * @returns {boolean}
 */
export function canDeleteProject(project, userEmail, siteAccessLevel) {
  return canCloseProject(project, userEmail, siteAccessLevel)
}

/**
 * Determine if the current user may switch a project's role (Leading <-> Contributing).
 * Uses the same identity check as canCloseProject: ADMIN, designated PM
 * (ProjectManagerEmail), creator (SubmittedByEmail), or the P4P PM (P4PPMEmail).
 * PM Members with 'owner' role are excluded.
 *
 * @param {object} project - Project record
 * @param {string} userEmail - Current user's email
 * @param {'ADMIN'|'USER'|null} siteAccessLevel - User's site group label
 * @returns {boolean}
 */
export function canChangeProjectRole(project, userEmail, siteAccessLevel) {
  return canCloseProject(project, userEmail, siteAccessLevel)
}

/**
 * Check if an effective role can perform a specific action.
 * @param {'owner'|'contributing'|'reader'|null} effectiveRole
 * @param {string} action - Key from PROJECT_ACTIONS
 * @returns {boolean}
 */
export function canPerformAction(effectiveRole, action) {
  if (!effectiveRole) return false
  const perms = PERMISSION_MAP[effectiveRole]
  return perms ? !!perms[action] : false
}

/**
 * Check if the user may validate a proposal into a project (opens the project
 * wizard pre-populated from the proposal). Allowed: ADMIN and P4P scope members.
 * @param {'ADMIN'|'USER'|null} siteAccessLevel - User's site group label
 * @param {Set<string>} userScopes - From deriveUserScopes() / fetchUserScopes()
 * @returns {boolean}
 */
export function canValidateProposal(siteAccessLevel, userScopes = new Set()) {
  return siteAccessLevel === 'ADMIN' || userScopes.has(P4P_SCOPE_TITLE)
}

/**
 * Filter projects by user access. Returns only projects the user can view.
 * @param {object[]} projects - All project records
 * @param {string} userEmail - Current user's email
 * @param {string} siteAccessLevel - User's group label
 * @param {object[]} allDelegations - All ProjectAccess records
 * @param {Set<string>} [userScopes] - PMScope values the user belongs to (additive grant)
 * @returns {object[]}
 */
export function filterProjectsByAccess(projects, userEmail, siteAccessLevel, allDelegations, userScopes = new Set()) {
  return projects.filter(project => {
    const projectDelegations = allDelegations.filter(
      d => d.ProjectUUID === project.UUID
    )
    const role = resolveEffectiveRole(project, userEmail, siteAccessLevel, projectDelegations, userScopes)
    return role !== null
  })
}

/**
 * Shared predicate for proposals and programs (scope-only access model).
 * ADMIN sees all. For non-admins, each item is kept when:
 *   - `publicWhenUnscoped = true`  AND the item has no PMScope set  -> public (everyone)
 *   - `publicWhenUnscoped = false` AND the item has no PMScope set  -> creator + ADMIN only
 *   - Item has a PMScope set -> kept if the user belongs to that scope OR is the creator
 *
 * Programs use `publicWhenUnscoped = true` (untagged programs are visible to all).
 * Proposals use `publicWhenUnscoped = false` (untagged proposals are creator+ADMIN only).
 *
 * @param {object[]} items
 * @param {string} userEmail
 * @param {'ADMIN'|'USER'|null} siteAccessLevel
 * @param {Set<string>} [userScopes]
 * @param {boolean} [publicWhenUnscoped] - true for programs, false for proposals
 * @returns {object[]}
 */
export function filterByScopeOrCreator(items, userEmail, siteAccessLevel, userScopes = new Set(), publicWhenUnscoped = false) {
  if (siteAccessLevel === 'ADMIN') return items
  const email = (userEmail || '').toLowerCase()
  return items.filter(item => {
    const hasScope = !!(item.PMScope && String(item.PMScope).trim())
    const isCreator = !!(item.SubmittedByEmail && item.SubmittedByEmail.toLowerCase() === email)
    if (!hasScope) return publicWhenUnscoped || isCreator
    return userScopes.has(item.PMScope) || isCreator
  })
}

/**
 * Single-item visibility check (DRY helper for detail routes).
 * Returns true if the item would survive `filterByScopeOrCreator` for this user.
 *
 * Use `publicWhenUnscoped = true` for programs, `false` for proposals.
 *
 * @param {object} item
 * @param {string} userEmail
 * @param {'ADMIN'|'USER'|null} siteAccessLevel
 * @param {Set<string>} [userScopes]
 * @param {boolean} [publicWhenUnscoped]
 * @returns {boolean}
 */
export function isScopeOrCreatorVisible(item, userEmail, siteAccessLevel, userScopes = new Set(), publicWhenUnscoped = false) {
  return filterByScopeOrCreator([item], userEmail, siteAccessLevel, userScopes, publicWhenUnscoped).length === 1
}

/**
 * Filter proposals by user access (publicWhenUnscoped = false).
 * Proposals without a PMScope are visible to the creator and ADMIN only.
 *
 * @param {object[]} proposals
 * @param {string} userEmail
 * @param {'ADMIN'|'USER'|null} siteAccessLevel
 * @param {Set<string>} [userScopes]
 * @returns {object[]}
 */
export function filterProposalsByAccess(proposals, userEmail, siteAccessLevel, userScopes = new Set()) {
  return filterByScopeOrCreator(proposals, userEmail, siteAccessLevel, userScopes, false)
}

/**
 * Filter programs by user access (publicWhenUnscoped = true).
 * Programs without a PMScope are visible to all users.
 *
 * @param {object[]} programs
 * @param {string} userEmail
 * @param {'ADMIN'|'USER'|null} siteAccessLevel
 * @param {Set<string>} [userScopes]
 * @returns {object[]}
 */
export function filterProgramsByAccess(programs, userEmail, siteAccessLevel, userScopes = new Set()) {
  return filterByScopeOrCreator(programs, userEmail, siteAccessLevel, userScopes, true)
}

/**
 * Apply all three access filters for a user in a single call.
 *
 * This is the single source of truth shared by home search and all exports.
 * Both must call this function -- they must never re-implement the filters
 * independently, so they can never drift apart.
 *
 * @param {object} params
 * @param {object[]} params.projects
 * @param {object[]} params.programs
 * @param {object[]} params.proposals
 * @param {string} params.userEmail
 * @param {'ADMIN'|'USER'|null} params.siteAccessLevel
 * @param {object[]} [params.delegations] - ProjectAccess records (required for projects filter)
 * @param {Set<string>} [params.userScopes]
 * @returns {{ projects: object[], programs: object[], proposals: object[] }}
 */
export function filterVisibleItems({ projects, programs, proposals, userEmail, siteAccessLevel, delegations = [], userScopes = new Set() }) {
  return {
    projects: filterProjectsByAccess(projects, userEmail, siteAccessLevel, delegations, userScopes),
    programs: filterProgramsByAccess(programs, userEmail, siteAccessLevel, userScopes),
    proposals: filterProposalsByAccess(proposals, userEmail, siteAccessLevel, userScopes),
  }
}

/**
 * Fetch delegation records for a specific user from the ProjectAccess list.
 * @param {object} siteApi - SiteApi instance
 * @param {string} userEmail - User email to query
 * @returns {Promise<object[]>}
 */
export async function fetchUserDelegations(siteApi, userEmail) {
  const listApi = siteApi.list(LIST_PROJECT_ACCESS)
  try {
    const items = await listApi.getItems({ UserEmail: (userEmail || '').toLowerCase() })
    return items
  } catch (err) {
    console.error('[fetchUserDelegations] failed', err)
    return []
  }
}

/**
 * Fetch all delegation records (for admin/filtering scenarios).
 * @param {object} siteApi - SiteApi instance
 * @returns {Promise<object[]>}
 */
export async function fetchAllDelegations(siteApi) {
  const listApi = siteApi.list(LIST_PROJECT_ACCESS)
  try {
    const items = await listApi.getItems()
    return items
  } catch (err) {
    console.error('[fetchAllDelegations] failed', err)
    return []
  }
}

/**
 * Pure variant of fetchUserScopes: derive the Set of PMScope names that
 * include the user, from already-loaded scope items (no fetch). Used by
 * routes that have already called loadScopes() to avoid a duplicate request.
 * @param {object[]} scopeItems - items from loadScopes()
 * @param {string} userEmail
 * @returns {Set<string>}
 */
export function deriveUserScopes(scopeItems, userEmail) {
  const email = (userEmail || '').toLowerCase()
  const scopeNames = new Set()
  for (const scope of (scopeItems || [])) {
    const members = Array.isArray(scope.Members) ? scope.Members : []
    const isMember = members.some(m => m && typeof m === 'object' && (m.email || '').toLowerCase() === email)
    if (isMember) scopeNames.add(scope.Title)
  }
  return scopeNames
}

/**
 * Fetch the set of PMScope names that include the given user as a member.
 * Reads the Scopes list, checks each active scope's Members array for the
 * user's email (case-insensitive). Returns an empty Set on any error
 * (fail-open -- grants nothing on failure).
 * @param {object} siteApi - SiteApi instance
 * @param {string} userEmail - Email of the current user
 * @returns {Promise<Set<string>>}
 */
export async function fetchUserScopes(siteApi, userEmail) {
  try {
    const activeScopes = await loadScopes(siteApi)
    return deriveUserScopes(activeScopes, userEmail)
  } catch (err) {
    console.error('[fetchUserScopes] failed', err)
    return new Set()
  }
}

/**
 * Load the full visibility context for the current user in a single call.
 * Combines CurrentUser identity with delegation records and scope membership
 * so callers never have to assemble these independently.
 *
 * Used by export functions that must apply the same visibility rules as home
 * search without receiving a pre-built context from their caller.
 *
 * @param {object} siteApi - SiteApi instance
 * @returns {Promise<{ userEmail: string, siteAccessLevel: 'ADMIN'|'USER'|null, delegations: object[], userScopes: Set<string> }>}
 */
export async function loadVisibilityContext(siteApi) {
  const user = new CurrentUser()
  const userEmail = user.get('email') || ''
  const [delegations, userScopes] = await Promise.all([
    fetchAllDelegations(siteApi),
    fetchUserScopes(siteApi, userEmail),
  ])
  return {
    userEmail,
    siteAccessLevel: user.accessLevel,
    delegations,
    userScopes,
  }
}

/**
 * Determine if the current user may edit another person's allocations.
 * Allowed: siteAccessLevel === 'ADMIN' or same email (self-edit).
 * Email comparison is case-insensitive.
 *
 * @param {string} targetEmail - email of the person whose allocation is being edited
 * @param {string} userEmail - current user's email
 * @param {'ADMIN'|'USER'|null} siteAccessLevel
 * @returns {boolean}
 */
export function canEditAllocation(targetEmail, userEmail, siteAccessLevel) {
  if (siteAccessLevel === 'ADMIN') return true
  const target = (targetEmail || '').trim().toLowerCase()
  const current = (userEmail || '').trim().toLowerCase()
  return target !== '' && target === current
}

/**
 * Determine if the current user may view another user's profile page.
 * Allowed: siteAccessLevel === 'ADMIN' or same email (self).
 * Email comparison is case-insensitive.
 *
 * @param {string} targetEmail - email of the profile owner
 * @param {string} userEmail - current user's email
 * @param {'ADMIN'|'USER'|null} siteAccessLevel
 * @returns {boolean}
 */
export function canViewProfile(targetEmail, userEmail, siteAccessLevel) {
  if (siteAccessLevel === 'ADMIN') return true
  const target = (targetEmail || '').trim().toLowerCase()
  const current = (userEmail || '').trim().toLowerCase()
  return target !== '' && target === current
}

/**
 * Determine if the current user may edit a program or proposal.
 * Allowed identities: site ADMIN or the item's creator (SubmittedByEmail).
 * Email comparison is case-insensitive.
 *
 * Used by programs/detail and proposals/detail to gate the Edit tab and Save
 * handler. Shared helper so both routes use the same rule (DRY).
 *
 * @param {object} item - Program or proposal record (must have SubmittedByEmail)
 * @param {string} userEmail - Current user's email
 * @param {'ADMIN'|'USER'|null} siteAccessLevel - User's site group label
 * @returns {boolean}
 */
export function canEditOwnedItem(item, userEmail, siteAccessLevel) {
  if (siteAccessLevel === 'ADMIN') return true
  const email = (userEmail || '').trim().toLowerCase()
  return !!(item.SubmittedByEmail && item.SubmittedByEmail.toLowerCase() === email)
}
