/**
 * Project involvement resolver.
 *
 * Pure module: no SPARC imports, no side effects.
 *
 * Note on Sponsor normalization: this module implements a minimal pure
 * normaliser instead of importing toIdentityList from utils/form-helpers.js.
 * form-helpers.js imports SPARC components (FieldLabel, TextInput, etc.) which
 * makes it unsuitable for contexts where SPARC is not available. The logic
 * here is functionally identical to toIdentityList; it is intentionally kept
 * small and local to avoid the import chain.
 */

/**
 * Normalize a Sponsor-style field value (UserIdentity[] or legacy single
 * object) to a plain email string array.
 * @param {*} raw - as parsed by ListApi (auto-parsed from JSON)
 * @returns {string[]} lowercase email strings
 */
function sponsorEmails(raw) {
  if (!raw) return []
  const list = Array.isArray(raw) ? raw : (typeof raw === 'object' && raw.email ? [raw] : [])
  return list.filter(item => item && item.email).map(item => item.email.toLowerCase())
}

/**
 * Normalize a Stakeholders field (UserIdentity[]) to email strings.
 * @param {*} raw
 * @returns {string[]}
 */
function stakeholderEmails(raw) {
  if (!Array.isArray(raw)) return []
  return raw.filter(item => item && item.email).map(item => item.email.toLowerCase())
}

/**
 * Returns an ordered list of role labels describing how the given user is
 * involved in a project.
 *
 * Order and checked fields:
 *   1. 'Project Manager'  -- ProjectManagerEmail
 *   2. 'P4P PM'           -- P4PPMEmail
 *   3. 'PM Member'        -- PMMembersEmail (semicolon-separated list)
 *   4. 'SPOC'             -- SPOCEmail
 *   5. 'Sponsor'          -- Sponsor (UserIdentity[] or legacy single object)
 *   6. 'Stakeholder'      -- Stakeholders (UserIdentity[])
 *   7. 'Creator'          -- SubmittedByEmail
 *
 * Email comparison is case-insensitive. An empty array is returned when the
 * user has no involvement.
 *
 * @param {object} project - project record as returned by ListApi
 * @param {string} email   - user email to check
 * @returns {string[]} ordered role label strings
 */
export function getProjectInvolvement(project, email) {
  if (!project || !email) return []
  const e = email.toLowerCase()
  const roles = []

  // 1. Project Manager
  if (project.ProjectManagerEmail && project.ProjectManagerEmail.toLowerCase() === e) {
    roles.push('Project Manager')
  }

  // 2. P4P PM
  if (project.P4PPMEmail && project.P4PPMEmail.toLowerCase() === e) {
    roles.push('P4P PM')
  }

  // 3. PM Member (semicolon-separated)
  const pmMemberEmails = (project.PMMembersEmail || '')
    .split(';')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean)
  if (pmMemberEmails.includes(e)) {
    roles.push('PM Member')
  }

  // 4. SPOC
  if (project.SPOCEmail && project.SPOCEmail.toLowerCase() === e) {
    roles.push('SPOC')
  }

  // 5. Sponsor (UserIdentity[] or legacy single object -- pure normaliser)
  if (sponsorEmails(project.Sponsor).includes(e)) {
    roles.push('Sponsor')
  }

  // 6. Stakeholder (UserIdentity[])
  if (stakeholderEmails(project.Stakeholders).includes(e)) {
    roles.push('Stakeholder')
  }

  // 7. Creator
  if (project.SubmittedByEmail && project.SubmittedByEmail.toLowerCase() === e) {
    roles.push('Creator')
  }

  return roles
}
