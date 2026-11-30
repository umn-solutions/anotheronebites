import { LIST_SCOPES, LIST_PROJECTS, LIST_PROGRAMS, LIST_PROPOSALS, P4P_SCOPE_TITLE } from './constants.js'

/**
 * Load all active scopes from the Scopes list.
 * Each returned item includes Id, Title, Members (UserIdentity[]), IsActive, and odata.etag.
 * ListApi auto-parses Members from JSON to array on read.
 * @param {object} siteApi - SiteApi instance
 * @returns {Promise<object[]>} Active scope items
 */
export async function loadScopes(siteApi) {
  const items = await siteApi.list(LIST_SCOPES).getItems()
  return items.filter(s => s.IsActive === true || s.IsActive === 'true')
}

/**
 * Derive a string[] of scope names for use as ComboBox dataset.
 * Returns ALL active scopes regardless of membership.
 * Use for admin-only screens and import validation.
 * @param {object[]} scopeItems - Items returned by loadScopes()
 * @returns {string[]}
 */
export function getScopeOptions(scopeItems) {
  return scopeItems.map(s => s.Title)
}

/**
 * Derive a string[] of scope names the current user may tag items with.
 *
 * - ADMIN: returns all active scope titles (same as getScopeOptions).
 * - Everyone else: only active scopes whose Members array contains the user
 *   (case-insensitive email comparison).
 * - If currentValue is a non-empty title that is not in the result (e.g. an
 *   existing item tagged with a scope the user no longer belongs to, or a
 *   resumed draft), it is appended so the stored value stays visible and
 *   selectable and is never silently dropped on save.
 *
 * @param {object[]} scopeItems - Items returned by loadScopes() (active scopes only)
 * @param {string} userEmail
 * @param {string|null} siteAccessLevel - 'ADMIN' | 'USER' | null
 * @param {string} [currentValue=''] - Stored PMScope value on an existing item or draft
 * @returns {string[]}
 */
export function getUserScopeOptions(scopeItems, userEmail, siteAccessLevel, currentValue = '') {
  if (siteAccessLevel === 'ADMIN') {
    return getScopeOptions(scopeItems)
  }
  const email = (userEmail || '').toLowerCase()
  const userScopes = (scopeItems || []).filter(scope => {
    const members = Array.isArray(scope.Members) ? scope.Members : []
    return members.some(m => m && (m.email || '').toLowerCase() === email)
  })
  const titles = userScopes.map(s => s.Title)
  if (currentValue && typeof currentValue === 'string' && !titles.includes(currentValue)) {
    titles.push(currentValue)
  }
  return titles
}

/**
 * Return the raw UserIdentity members of the P4P scope.
 * Returns an empty array if the P4P scope row is missing or has no members.
 * @param {object[]} scopeItems - Items returned by loadScopes()
 * @returns {Array<{ email: string, displayName: string }>}
 */
export function getP4PMembers(scopeItems) {
  const p4p = (scopeItems || []).find(s => s.Title === P4P_SCOPE_TITLE)
  if (!p4p) return []
  return Array.isArray(p4p.Members) ? p4p.Members.filter(m => m && m.email && m.displayName) : []
}

/**
 * Return ComboBox-compatible options for the P4P scope members.
 * Shape: `{ label: displayName, value: { email, displayName } }`
 * @param {object[]} scopeItems - Items returned by loadScopes()
 * @returns {Array<{ label: string, value: { email: string, displayName: string } }>}
 */
export function getP4PMemberOptions(scopeItems) {
  return getP4PMembers(scopeItems).map(m => ({ label: m.displayName, value: { email: m.email, displayName: m.displayName } }))
}

/**
 * Check if the given user is a member of the P4P scope.
 * Email comparison is case-insensitive.
 * @param {object[]} scopeItems - Items returned by loadScopes()
 * @param {string} userEmail
 * @returns {boolean}
 */
export function isP4PMember(scopeItems, userEmail) {
  const email = (userEmail || '').toLowerCase()
  return getP4PMembers(scopeItems).some(m => m.email.toLowerCase() === email)
}

/**
 * Return the default PMScope ComboBox option for the given user.
 *
 * Priority:
 * 1. If the user is a member of the P4P scope, return P4P regardless of its list Id.
 * 2. Otherwise, return the user's earliest scope by ascending list Id.
 * 3. Return null when the user is not a member of any active scope.
 *
 * Email comparison is case-insensitive. Callers should pass the output of
 * loadScopes() so only active scope rows are considered.
 *
 * @param {object[]} scopeItems - Items returned by loadScopes() (active scopes only)
 * @param {string} userEmail
 * @returns {{ label: string, value: string }|null}
 */
export function getDefaultUserScope(scopeItems, userEmail) {
  // P4P always takes priority regardless of its list Id
  if (isP4PMember(scopeItems, userEmail)) {
    return { label: P4P_SCOPE_TITLE, value: P4P_SCOPE_TITLE }
  }
  // Fall back to the user's earliest scope by list Id
  const email = (userEmail || '').toLowerCase()
  const sorted = [...(scopeItems || [])].sort((a, b) => (a.Id || 0) - (b.Id || 0))
  const match = sorted.find(scope => {
    const members = Array.isArray(scope.Members) ? scope.Members : []
    return members.some(m => m && (m.email || '').toLowerCase() === email)
  })
  return match ? { label: match.Title, value: match.Title } : null
}

// ---------------------------------------------------------------------------
// Shared write helpers (used by scopes-tab and people-tab)
// ---------------------------------------------------------------------------

/**
 * Add a member to a scope row via updateItem.
 * No-ops if the person is already a member (case-insensitive email comparison).
 * Throws on SP error -- caller is responsible for catch + Toast.
 *
 * @param {object} listApi - ListApi for the Scopes list
 * @param {object} row - Scope list item (must have Id, Members, odata.etag)
 * @param {{ email: string, displayName: string }} identity
 * @returns {Promise<void>}
 */
export async function addScopeMember(listApi, row, identity) {
  const members = Array.isArray(row.Members) ? row.Members : []
  const emailLower = (identity.email || '').toLowerCase()
  const alreadyMember = members.some(m => (m.email || '').toLowerCase() === emailLower)
  if (alreadyMember) return
  const newMembers = [...members, { email: identity.email, displayName: identity.displayName }]
  await listApi.updateItem(row.Id, { Members: newMembers }, row['odata.etag'])
}

/**
 * Remove a member from a scope row via updateItem.
 * No-ops if the person is not a member.
 * Throws on SP error -- caller is responsible for catch + Toast.
 *
 * @param {object} listApi - ListApi for the Scopes list
 * @param {object} row - Scope list item (must have Id, Members, odata.etag)
 * @param {string} email - email of the member to remove (case-insensitive)
 * @returns {Promise<void>}
 */
export async function removeScopeMember(listApi, row, email) {
  const emailLower = (email || '').toLowerCase()
  const members = Array.isArray(row.Members) ? row.Members : []
  const newMembers = members.filter(m => (m.email || '').toLowerCase() !== emailLower)
  await listApi.updateItem(row.Id, { Members: newMembers }, row['odata.etag'])
}

// ---------------------------------------------------------------------------
// Scope usage and rename cascade helpers
// ---------------------------------------------------------------------------

/**
 * Count how many Projects, Programs, and Proposals use the given scope title
 * as their PMScope field. Returns totals and a flat list of items for cascade
 * updates (each with listName, id, and etag for a subsequent updateItem call).
 *
 * Throws on SP error -- caller is responsible for catch + Toast.
 *
 * @param {object} siteApi
 * @param {string} title - Current scope title (exact, case-sensitive match)
 * @returns {Promise<{
 *   projects: number,
 *   programs: number,
 *   proposals: number,
 *   items: Array<{ listName: string, id: number, etag: string }>
 * }>}
 */
export async function countScopeUsage(siteApi, title) {
  const [projects, programs, proposals] = await Promise.all([
    siteApi.list(LIST_PROJECTS).getItems({ PMScope: title }),
    siteApi.list(LIST_PROGRAMS).getItems({ PMScope: title }),
    siteApi.list(LIST_PROPOSALS).getItems({ PMScope: title }),
  ])
  const items = [
    ...projects.map(r => ({ listName: LIST_PROJECTS, id: r.Id, etag: r['odata.etag'] })),
    ...programs.map(r => ({ listName: LIST_PROGRAMS, id: r.Id, etag: r['odata.etag'] })),
    ...proposals.map(r => ({ listName: LIST_PROPOSALS, id: r.Id, etag: r['odata.etag'] })),
  ]
  return {
    projects: projects.length,
    programs: programs.length,
    proposals: proposals.length,
    items,
  }
}

/**
 * Rename a scope: update the Scopes row Title, then cascade PMScope updates to
 * every Project, Program, and Proposal that references the old title.
 *
 * Re-fetches items using the old title BEFORE renaming the scope row to get
 * fresh etags, avoiding stale-etag 412 errors on the cascade writes.
 *
 * Returns counts of updated and failed cascade items. The scope row rename
 * throws synchronously on conflict (caller handles via try/catch). Individual
 * cascade failures are collected in `errors` and do NOT throw.
 *
 * Does NOT show Toasts -- callers are responsible for user notification.
 *
 * @param {object} siteApi
 * @param {object} scopeRow - Full scope list item with Id, Title, and odata.etag
 * @param {string} newTitle
 * @returns {Promise<{ updated: number, failed: number, errors: Error[] }>}
 */
export async function renameScopeEverywhere(siteApi, scopeRow, newTitle) {
  const oldTitle = scopeRow.Title

  // 1. Fetch referencing items BEFORE renaming to capture fresh etags
  const { items } = await countScopeUsage(siteApi, oldTitle)

  // 2. Rename the scope row itself (throws on ConcurrencyConflict or SP error)
  await siteApi.list(LIST_SCOPES).updateItem(scopeRow.Id, { Title: newTitle }, scopeRow['odata.etag'])

  // 3. Cascade PMScope updates; allSettled so one failure does not block others
  const results = await Promise.allSettled(
    items.map(({ listName, id, etag }) =>
      siteApi.list(listName).updateItem(id, { PMScope: newTitle }, etag)
    )
  )

  const errors = []
  let updated = 0
  let failed = 0
  for (const result of results) {
    if (result.status === 'fulfilled') {
      updated++
    } else {
      failed++
      errors.push(result.reason)
    }
  }

  return { updated, failed, errors }
}
