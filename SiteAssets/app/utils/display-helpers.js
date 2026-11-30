/**
 * Shared display helpers for badge labels and CSS modifier classes.
 * Kept separate from access-control.js (business logic) and project-card.js
 * (card layout) so both can import without coupling.
 */
import { ACCESS_LEVEL_BADGE_LABELS } from './constants.js'

/**
 * Returns the CSS modifier class for an access-level badge.
 * Combine with `.app-status-badge` (detail header) or `.app-result-card__pill`
 * (card footer) as the base class -- both size/shape classes are compatible.
 *
 * @param {string} accessLevel - NoRestriction | Internal | Confidential
 * @returns {string} modifier class string (e.g. "app-access-badge--confidential")
 */
export function accessBadgeModifier(accessLevel) {
  const key = (accessLevel || 'NoRestriction').toLowerCase()
  return `app-access-badge--${key}`
}

/**
 * Short human-readable label for an access level value.
 * Falls back to the raw value if not in the map.
 * @param {string} accessLevel
 * @returns {string}
 */
export function accessLevelLabel(accessLevel) {
  return ACCESS_LEVEL_BADGE_LABELS[accessLevel] || accessLevel || 'No restriction'
}

/**
 * Generate uppercase initials from a display name.
 * Returns the first letter of the first word and the first letter of the last
 * word (up to 2 characters). Falls back to '?' when name is empty.
 *
 * Examples:
 *   'John Doe'       -> 'JD'
 *   'Alice'          -> 'A'
 *   ''               -> '?'
 *
 * @param {string} name - display name
 * @returns {string} 1-2 uppercase characters
 */
export function initials(name) {
  if (!name || typeof name !== 'string') return '?'
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0][0].toUpperCase()
  return (words[0][0] + words[words.length - 1][0]).toUpperCase()
}
