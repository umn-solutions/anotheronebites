/**
 * UserProfiles list helpers: load, find, ensure, sync, and update.
 *
 * May import SystemError and UserIdentity from SPARC (browser environment).
 * Must NOT import Toast or CurrentUser (the setup page imports this module).
 * No Toast calls: callers handle UX. Every catch logs per error-logging rules.
 */

import { SystemError, UserIdentity } from '../libs/nofbiz/nofbiz.base.js'
import { LIST_USER_PROFILES } from './constants.js'
import { loadScopes, getP4PMembers } from './scopes.js'

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

/**
 * Load all UserProfiles rows.
 *
 * @param {object} siteApi
 * @returns {Promise<Array<{ id: number, etag: string, email: string, displayName: string, role: string, raw: object }>>}
 * @throws {SystemError('UserProfilesListMissing', ..., { breaksFlow: false })} when the list cannot be read
 */
export async function loadProfiles(siteApi) {
  try {
    const items = await siteApi.list(LIST_USER_PROFILES).getItems()
    return items.map(item => ({
      id: item.Id,
      etag: item['odata.etag'] || '',
      email: (item.UserEmail || '').toLowerCase(),
      displayName: item.Title || '',
      role: item.Role || '',
      raw: item,
    }))
  } catch (err) {
    console.error('[loadProfiles] failed to load UserProfiles list', err)
    throw new SystemError(
      'UserProfilesListMissing',
      'Could not read the UserProfiles list. Run Full Setup first.',
      { cause: err, breaksFlow: false }
    )
  }
}

// ---------------------------------------------------------------------------
// Find
// ---------------------------------------------------------------------------

/**
 * Find a profile by email (case-insensitive) in a pre-loaded profiles array.
 * Returns undefined when not found.
 * @param {Array<{ email: string }>} profiles - result of loadProfiles()
 * @param {string} email
 * @returns {{ id: number, etag: string, email: string, displayName: string, role: string, raw: object }|undefined}
 */
export function findProfile(profiles, email) {
  const normalized = (email || '').toLowerCase()
  return profiles.find(p => p.email === normalized)
}

// ---------------------------------------------------------------------------
// Ensure (self-heal)
// ---------------------------------------------------------------------------

/**
 * Ensure a UserProfiles row exists for the given identity.
 * Returns the existing profile when found, or creates and returns a new one.
 * Best-effort: logs on failure but does not rethrow.
 *
 * @param {object} siteApi
 * @param {{ email: string, displayName: string }} identity
 * @param {Array|null} [profiles] - pre-loaded profiles array; null forces a fresh fetch
 * @returns {Promise<{ id: number, etag: string, email: string, displayName: string, role: string, raw: object }|null>}
 */
export async function ensureProfile(siteApi, identity, profiles = null) {
  const email = (identity.email || '').toLowerCase()
  if (!email) {
    console.warn('[ensureProfile] skipped: empty email')
    return null
  }

  try {
    const list = siteApi.list(LIST_USER_PROFILES)

    // Try a targeted CAML fetch first so we don't need a full loadProfiles() call.
    if (profiles === null) {
      try {
        const items = await list.getItems({ UserEmail: email })
        if (items.length > 0) {
          const item = items[0]
          return {
            id: item.Id,
            etag: item['odata.etag'] || '',
            email: (item.UserEmail || '').toLowerCase(),
            displayName: item.Title || '',
            role: item.Role || '',
            raw: item,
          }
        }
      } catch (fetchErr) {
        console.warn('[ensureProfile] targeted fetch failed, falling back to create', fetchErr)
      }
    } else {
      const existing = findProfile(profiles, email)
      if (existing) return existing
    }

    // Create new profile row
    const user = new UserIdentity(email, identity.displayName)
    const payload = {
      Title: identity.displayName,
      User: user,
      UserEmail: email,
      Role: '',
    }
    const created = await list.createItem(payload)
    return {
      id: created.Id,
      etag: created['odata.etag'] || '',
      email,
      displayName: identity.displayName,
      role: '',
      raw: created,
    }
  } catch (err) {
    console.error('[ensureProfile] failed', { email, err })
    return null
  }
}

// ---------------------------------------------------------------------------
// Sync P4P profiles
// ---------------------------------------------------------------------------

/**
 * Sync UserProfiles rows for all current P4P scope members.
 * Sequential creates so progress can be streamed; never throws (best-effort).
 *
 * @param {object} siteApi
 * @param {{ onProgress?: (event: { type: 'info'|'created'|'failed', message: string, email?: string }) => void }} [options]
 * @returns {Promise<{ p4pCount: number, created: string[], alreadyPresent: number, failed: Array<{ email: string, err: unknown }>, notInP4P: Array<{ email: string, displayName: string }> }>}
 */
export async function syncP4PProfiles(siteApi, { onProgress } = {}) {
  const notify = onProgress ?? (() => {})
  const result = { p4pCount: 0, created: [], alreadyPresent: 0, failed: [], notInP4P: [] }

  notify({ type: 'info', message: 'Loading P4P scope members...' })

  let p4pMembers = []
  try {
    const scopes = await loadScopes(siteApi)
    p4pMembers = getP4PMembers(scopes)
    result.p4pCount = p4pMembers.length
    notify({ type: 'info', message: `Found ${p4pMembers.length} P4P member(s).` })
  } catch (err) {
    console.error('[syncP4PProfiles] failed to load scopes', err)
    notify({ type: 'failed', message: 'Could not load P4P scope. Aborting sync.' })
    return result
  }

  // Load existing profiles once
  let profiles = []
  try {
    profiles = await loadProfiles(siteApi)
  } catch (err) {
    // SystemError('UserProfilesListMissing') -- pass a clear message to the UI
    console.error('[syncP4PProfiles] failed to load UserProfiles', err)
    notify({ type: 'failed', message: 'UserProfiles list not found. Run Full Setup first.' })
    return result
  }

  // Build a set of emails present in profiles that are NOT in P4P (for the notInP4P list)
  const p4pEmailSet = new Set(p4pMembers.map(m => m.email.toLowerCase()))
  for (const profile of profiles) {
    if (profile.email && !p4pEmailSet.has(profile.email)) {
      result.notInP4P.push({ email: profile.email, displayName: profile.displayName })
    }
  }

  // Dedupe p4pMembers by email to avoid duplicate creates when the same person
  // appears more than once in the scope's Members array.
  const seenEmails = new Set()
  const uniqueMembers = []
  for (const member of p4pMembers) {
    const lc = member.email.toLowerCase()
    if (!seenEmails.has(lc)) {
      seenEmails.add(lc)
      uniqueMembers.push(member)
    }
  }

  // Sequential creates for each P4P member
  for (const member of uniqueMembers) {
    const email = member.email.toLowerCase()
    const existing = findProfile(profiles, email)

    if (existing) {
      result.alreadyPresent++
      notify({ type: 'info', message: `Already present: ${member.displayName}`, email })
      continue
    }

    try {
      const user = new UserIdentity(email, member.displayName)
      const payload = {
        Title: member.displayName,
        User: user,
        UserEmail: email,
        Role: '',
      }
      const created = await siteApi.list(LIST_USER_PROFILES).createItem(payload)
      result.created.push(email)
      // Push to in-memory array so subsequent iterations don't create duplicates
      profiles.push({
        id: created.Id,
        etag: created['odata.etag'] || '',
        email,
        displayName: member.displayName,
        role: '',
        raw: created,
      })
      notify({ type: 'created', message: `Created profile: ${member.displayName}`, email })
    } catch (err) {
      console.error('[syncP4PProfiles] createItem failed', { email, err })
      result.failed.push({ email, err })
      notify({ type: 'failed', message: `Failed to create profile for ${member.displayName}`, email })
    }
  }

  return result
}

// ---------------------------------------------------------------------------
// Update role
// ---------------------------------------------------------------------------

/**
 * Update the Role field on a UserProfiles row.
 * ConcurrencyConflict (412) is NOT caught here -- callers handle re-fetch + retry.
 *
 * @param {object} siteApi
 * @param {{ id: number, etag: string }} profile
 * @param {string} role - new role string (free text)
 * @returns {Promise<object>} updated item
 */
export async function updateProfileRole(siteApi, profile, role) {
  try {
    const updated = await siteApi.list(LIST_USER_PROFILES).updateItem(profile.id, { Role: role }, profile.etag)
    return updated
  } catch (err) {
    console.error('[updateProfileRole] failed', { profileId: profile.id, role, err })
    throw err
  }
}
