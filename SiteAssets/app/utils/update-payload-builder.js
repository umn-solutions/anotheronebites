import { generateUUIDv4 } from '../libs/nofbiz/nofbiz.base.js'

// Valid tag values stored on ProjectUpdates items.
export const UPDATE_TAG_OPTIONS = ['Update', 'Milestone', 'Risk', 'Decision']

/**
 * Returns "Week DD/MM" where DD/MM is the Monday of the week containing the
 * given date. When no date is provided, uses the current date.
 *
 * Extracted from routes/projects/utils/updates-tab.js so both the New Update
 * dialog and the Excel import feature share the same title default logic.
 *
 * @param {Date|string} [date] - Date to compute the Monday label for (defaults to today)
 * @returns {string}
 */
export function getMondayLabel(date) {
  const d = date ? (date instanceof Date ? date : new Date(date)) : new Date()
  if (isNaN(d.getTime())) return 'Week'
  const day = d.getDay()
  const daysSinceMonday = day === 0 ? 6 : day - 1
  const mon = new Date(d)
  mon.setDate(d.getDate() - daysSinceMonday)
  const dd = String(mon.getDate()).padStart(2, '0')
  const mm = String(mon.getMonth() + 1).padStart(2, '0')
  return `Week ${dd}/${mm}`
}

/**
 * Build a ProjectUpdates list item payload ready for siteApi.list(...).createItem().
 *
 * Shared by the New Update dialog (updates-tab.js) and the Excel import feature.
 * The caller is responsible for fetching the project UUID, resolving the author
 * identity, and validating required fields before calling this function.
 *
 * @param {object} opts
 * @param {string} opts.projectUuid - UUID of the target project
 * @param {string} opts.updateDate - ISO date string (YYYY-MM-DD)
 * @param {string} opts.title - Update title (pre-computed by caller)
 * @param {string} opts.tag - Tag value; falls back to 'Update' if not in UPDATE_TAG_OPTIONS
 * @param {string} opts.description - Update description (required, non-empty)
 * @param {{ email: string, displayName: string }} opts.submittedBy - Author identity
 * @returns {object} SharePoint list item payload
 */
export function buildUpdatePayload({ projectUuid, updateDate, title, tag, description, submittedBy }) {
  const uuid = generateUUIDv4()
  const normalizedTag = UPDATE_TAG_OPTIONS.includes(tag) ? tag : 'Update'
  return {
    Title: title || getMondayLabel(updateDate || undefined),
    UUID: uuid,
    ProjectUUID: projectUuid,
    Tag: normalizedTag,
    Description: description,
    UpdateDate: updateDate || new Date().toISOString().split('T')[0],
    SubmittedBy: submittedBy,
    SubmittedByEmail: submittedBy.email,
  }
}
