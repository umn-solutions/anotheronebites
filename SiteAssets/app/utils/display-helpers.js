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
