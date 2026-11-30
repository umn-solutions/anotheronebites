/**
 * Drafts utility -- shared draft I/O and serialization for all three create forms.
 *
 * All draft list operations (create, update, delete, fetch) live here so the
 * three route files share a single implementation. Each form type has its own
 * serialize/deserialize helpers that produce a versioned { version, itemType,
 * fields } payload stored as JSON in the Drafts.Payload Note field.
 *
 * Payload version: 1
 *
 * Save flow:
 *   1. Call serializeXxxDraft(formFields) -> payloadObj
 *   2. Call saveDraft(siteApi, user, { draftId?, draftEtag?, itemType, title, payloadObj })
 *      - draftId null/undefined => createItem (new draft)
 *      - draftId set => updateItem (overwrite existing draft)
 *   3. Store returned { id, etag } for subsequent saves in the same session.
 *
 * Resume flow:
 *   1. Read QUERY_PARAM_DRAFT from Router.queryParams.
 *   2. Call loadUserDrafts(siteApi, userEmail) to get all user drafts.
 *   3. Find the matching item by Id.
 *   4. Parse Payload JSON -> payloadObj.
 *   5. Pre-populate FormField values before building components.
 *      PeoplePicker fields: use resetPeoplePickerToStored() AFTER building pickers.
 *
 * Delete flow:
 *   - Call deleteDraft(siteApi, draftId, draftEtag).
 *   - On ConcurrencyConflict: re-fetch, retry with fresh etag (handled by caller).
 */

import { Toast } from '../libs/nofbiz/nofbiz.base.js'
import { LIST_DRAFTS } from './constants.js'

// ---------------------------------------------------------------------------
// Serializers -- one per item type
// ---------------------------------------------------------------------------

/**
 * Serialize the project wizard state into a versioned payload object.
 *
 * ComboBox values are stored as full option objects { label, value } so they
 * round-trip through de-serialization without a re-resolve step.
 * PeoplePicker / multi-person fields store UserIdentity[] arrays.
 *
 * @param {object} opts
 * @param {string}  opts.role            - 'Leading' | 'Contributing' | ''
 * @param {number}  opts.step            - Current wizard step index (0-based)
 * @param {string}  opts.proposalUuid    - Non-empty when opened from a proposal
 * @param {object}  opts.projectName     - FormField.value (string)
 * @param {object}  opts.context         - FormField.value (string)
 * @param {object}  opts.objectives      - FormField.value (string)
 * @param {object}  opts.startDate       - FormField.value (string)
 * @param {object}  opts.expectedEndDate - FormField.value (string)
 * @param {object}  opts.pmOwner         - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.umbrella        - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.gdpr            - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.accessLevel     - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.projectType     - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.subCategory     - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.techProject     - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.techPhase       - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.businessLine    - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.product         - FormField.value (string)
 * @param {Array}   opts.sponsors        - FormField.value (UserIdentity[])
 * @param {Array}   opts.stakeholders    - FormField.value (UserIdentity[])
 * @param {Array}   opts.pmMembers       - FormField.value (UserIdentity[])
 * @param {object}  opts.p4pPm           - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.spoc            - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.status          - FormField.value (ComboBoxOptionProps | '')
 * @param {object}  opts.pmScope         - FormField.value (ComboBoxOptionProps | '')
 * @param {number}  opts.allocation      - FormField.value (number)
 * @returns {object}
 */
export function serializeProjectDraft(opts) {
  return {
    version: 1,
    itemType: 'Project',
    step: opts.step ?? 0,
    role: opts.role ?? '',
    proposalUuid: opts.proposalUuid ?? '',
    fields: {
      projectName:     opts.projectName     ?? '',
      context:         opts.context         ?? '',
      objectives:      opts.objectives      ?? '',
      startDate:       opts.startDate       ?? '',
      expectedEndDate: opts.expectedEndDate ?? '',
      pmOwner:         opts.pmOwner         ?? '',
      umbrella:        opts.umbrella        ?? '',
      gdpr:            opts.gdpr            ?? '',
      accessLevel:     opts.accessLevel     ?? '',
      projectType:     opts.projectType     ?? '',
      subCategory:     opts.subCategory     ?? '',
      techProject:     opts.techProject     ?? '',
      techPhase:       opts.techPhase       ?? '',
      businessLine:    opts.businessLine    ?? '',
      product:         opts.product         ?? '',
      sponsors:        Array.isArray(opts.sponsors)      ? opts.sponsors      : [],
      stakeholders:    Array.isArray(opts.stakeholders)  ? opts.stakeholders  : [],
      pmMembers:       Array.isArray(opts.pmMembers)     ? opts.pmMembers     : [],
      p4pPm:           opts.p4pPm           ?? '',
      spoc:            opts.spoc            ?? '',
      status:          opts.status          ?? '',
      pmScope:         opts.pmScope         ?? '',
      allocation:      opts.allocation      ?? 0,
    },
  }
}

/**
 * Serialize the proposal create form state into a versioned payload.
 *
 * @param {object} opts
 * @param {string} opts.title         - FormField.value (string)
 * @param {string} opts.context       - FormField.value (string)
 * @param {object} opts.projectType   - FormField.value (ComboBoxOptionProps | '')
 * @param {object} opts.businessLine  - FormField.value (ComboBoxOptionProps | '')
 * @param {object} opts.pmScope       - FormField.value (ComboBoxOptionProps | '')
 * @param {object} opts.status        - FormField.value (ComboBoxOptionProps | '')
 * @returns {object}
 */
export function serializeProposalDraft(opts) {
  return {
    version: 1,
    itemType: 'Proposal',
    fields: {
      title:        opts.title        ?? '',
      context:      opts.context      ?? '',
      projectType:  opts.projectType  ?? '',
      businessLine: opts.businessLine ?? '',
      pmScope:      opts.pmScope      ?? '',
      status:       opts.status       ?? '',
    },
  }
}

/**
 * Serialize the program create form state into a versioned payload.
 *
 * @param {object} opts
 * @param {string} opts.programName  - FormField.value (string)
 * @param {string} opts.context      - FormField.value (string)
 * @param {object} opts.sponsor      - FormField.value (ComboBoxOptionProps | '')
 * @param {Array}  opts.stakeholders - FormField.value (UserIdentity[])
 * @param {object} opts.pmScope      - FormField.value (ComboBoxOptionProps | '')
 * @param {object} opts.umbrella     - FormField.value (ComboBoxOptionProps | '')
 * @returns {object}
 */
export function serializeProgramDraft(opts) {
  return {
    version: 1,
    itemType: 'Program',
    fields: {
      programName:  opts.programName ?? '',
      context:      opts.context     ?? '',
      sponsor:      opts.sponsor     ?? '',
      stakeholders: Array.isArray(opts.stakeholders) ? opts.stakeholders : [],
      pmScope:      opts.pmScope     ?? '',
      umbrella:     opts.umbrella    ?? '',
    },
  }
}

// ---------------------------------------------------------------------------
// Draft display title helpers
// ---------------------------------------------------------------------------

/**
 * Compute the Title field for a Drafts list item given the payload.
 * Falls back to 'Untitled <type>' when the user has not entered a name.
 *
 * @param {object} payload - Deserialized payload
 * @returns {string}
 */
export function computeDraftTitle(payload) {
  if (!payload) return 'Untitled draft'
  switch (payload.itemType) {
    case 'Project':
      return (payload.fields?.projectName || '').trim() || 'Untitled project'
    case 'Proposal':
      return (payload.fields?.title || '').trim() || 'Untitled proposal'
    case 'Program':
      return (payload.fields?.programName || '').trim() || 'Untitled program'
    default:
      return 'Untitled draft'
  }
}

// ---------------------------------------------------------------------------
// List I/O
// ---------------------------------------------------------------------------

/**
 * Save a draft to the Drafts SharePoint list.
 *
 * Creates a new item when draftId is null/undefined; updates the existing item
 * otherwise (requires draftEtag for optimistic concurrency).
 *
 * Returns { id, etag } of the saved item so the caller can persist them for
 * subsequent saves in the same session.
 *
 * @param {SiteApi} siteApi
 * @param {CurrentUser} user
 * @param {object} opts
 * @param {number|null}  opts.draftId    - Existing draft SP item Id (null = create)
 * @param {string|null}  opts.draftEtag  - ETag for update (required when draftId set)
 * @param {string}       opts.itemType   - 'Project' | 'Proposal' | 'Program'
 * @param {object}       opts.payload    - Serialized payload object
 * @returns {Promise<{ id: number, etag: string }>}
 */
export async function saveDraft(siteApi, user, { draftId, draftEtag, itemType, payload }) {
  const title = computeDraftTitle(payload)
  const payloadJson = JSON.stringify(payload)
  const listApi = siteApi.list(LIST_DRAFTS)

  if (draftId) {
    // Update existing draft
    await listApi.updateItem(draftId, {
      Title: title,
      Payload: payloadJson,
    }, draftEtag)
    // After an update the etag changes. The mock uses a static '"<id>"' pattern so
    // it stays the same, but real SP increments it. Re-fetch the fresh etag.
    const fresh = await listApi.getItems({ SubmittedByEmail: user.get('email') })
    const updated = fresh.find(it => it.Id === draftId)
    return { id: draftId, etag: updated?.['odata.etag'] ?? draftEtag }
  }

  // Create new draft
  const created = await listApi.createItem({
    Title: title,
    ItemType: itemType,
    Payload: payloadJson,
    SubmittedBy: { email: user.get('email'), displayName: user.get('displayName') },
    SubmittedByEmail: user.get('email'),
  })
  return { id: created.Id, etag: created['odata.etag'] }
}

/**
 * Load all drafts for the current user, ordered newest-first.
 *
 * @param {SiteApi} siteApi
 * @param {string}  userEmail
 * @returns {Promise<Array>}
 */
export async function loadUserDrafts(siteApi, userEmail) {
  const items = await siteApi.list(LIST_DRAFTS).getItems(
    { SubmittedByEmail: userEmail },
    { orderBy: [{ field: 'Modified', ascending: false }] },
  )
  return items
}

/**
 * Delete a draft item.
 *
 * @param {SiteApi} siteApi
 * @param {number}  draftId
 * @param {string}  draftEtag
 * @returns {Promise<void>}
 */
export async function deleteDraft(siteApi, draftId, draftEtag) {
  await siteApi.list(LIST_DRAFTS).deleteItem(draftId, draftEtag)
}

/**
 * Load a single draft by ID for the given user.
 *
 * Returns the parsed payload and etag on success, or null on any failure
 * (not found, parse error, fetch error). All failures are logged via
 * console.error/console.warn; the caller is responsible for showing
 * Toast.warning so the message can be route-specific.
 *
 * @param {object} siteApi
 * @param {string} userEmail
 * @param {number} draftId
 * @param {string} [logTag] - Prefix for console messages (e.g. '[projects/new]')
 * @returns {Promise<{ payload: object, etag: string } | null>}
 */
export async function loadDraftById(siteApi, userEmail, draftId, logTag = '[loadDraftById]') {
  if (!draftId) return null
  try {
    const userDrafts = await loadUserDrafts(siteApi, userEmail)
    const found = userDrafts.find(it => it.Id === draftId)
    if (!found) {
      console.warn(`${logTag} draft not found for user`, { id: draftId })
      return null
    }
    const etag = found['odata.etag']
    try {
      const payload = typeof found.Payload === 'object' ? found.Payload : JSON.parse(found.Payload)
      return { payload, etag }
    } catch (parseErr) {
      console.warn(`${logTag} could not parse draft payload`, { id: draftId, parseErr })
      return null
    }
  } catch (err) {
    console.error(`${logTag} failed to load draft`, { id: draftId, err })
    return null
  }
}

/**
 * Delete a draft after a successful form submission, re-fetching a fresh etag
 * to guard against concurrency conflicts. Tolerates missing drafts (already gone).
 *
 * On failure: logs the error and shows Toast.warning so the user can tidy up
 * manually from My Drafts. Never throws -- caller flow must not break.
 *
 * @param {object} siteApi
 * @param {string} userEmail
 * @param {number} draftId
 * @param {string} [logTag] - Prefix for console messages (e.g. '[projects/new]')
 * @param {string} [itemLabel] - Human label for the success toast context (e.g. 'project')
 * @returns {Promise<void>}
 */
export async function attemptDraftDeletion(siteApi, userEmail, draftId, logTag = '[attemptDraftDeletion]', itemLabel = 'item') {
  if (!draftId) return
  try {
    const userDrafts = await loadUserDrafts(siteApi, userEmail)
    const fresh = userDrafts.find(it => it.Id === draftId)
    if (!fresh) return  // already gone -- no-op
    await deleteDraft(siteApi, draftId, fresh['odata.etag'])
  } catch (err) {
    console.error(`${logTag} draft deletion failed after ${itemLabel} create`, { draftId, err })
    Toast.warning(`${itemLabel.charAt(0).toUpperCase() + itemLabel.slice(1)} created, but the draft could not be removed. Please delete it manually from My Drafts.`)
  }
}
