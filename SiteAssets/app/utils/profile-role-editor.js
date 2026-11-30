/**
 * Inline role editor for UserProfiles.
 * Used by both the profile page and the admin People tab (DRY).
 *
 * buildRoleEditor(opts) -> Container
 *
 * When isAdmin=true: shows a ComboBox (allowCreate: true) + Save button.
 * When isAdmin=false: shows a read-only text with the current role.
 *
 * ConcurrencyConflict on save: shows an error Toast; calls onSaved so the
 * host can refetch and retry.
 *
 * @param {object} opts
 * @param {object} opts.siteApi - SiteApi instance
 * @param {{ id: number, etag: string, email: string, role: string }|null} opts.profile
 *   Current profile row; null when the person has no row yet.
 * @param {Array<{ email: string, role: string }>} opts.profiles
 *   All loaded profiles; used to derive the role options dataset.
 * @param {{ email: string, displayName: string }} opts.person
 *   The person whose role is being edited.
 * @param {boolean} opts.isAdmin - True when the viewer has ADMIN access level.
 * @param {function} opts.onSaved - Async callback invoked after a successful save;
 *   the host should refetch profiles and rebuild the editor.
 * @returns {Container}
 */

import {
  Container, Text, Button, ComboBox, FormField, Toast,
} from '../libs/nofbiz/nofbiz.base.js'
import { ensureProfile, updateProfileRole } from './profiles.js'

/**
 * Derive distinct non-empty role strings from a loaded profiles array.
 * Returns options suitable for a ComboBox dataset.
 * @param {Array<{ role: string }>} profiles
 * @returns {Array<{ label: string, value: string }>}
 */
export function deriveRoleOptions(profiles) {
  const seen = new Set()
  const opts = []
  for (const p of profiles) {
    const r = (p.role || '').trim()
    if (r && !seen.has(r)) {
      seen.add(r)
      opts.push({ label: r, value: r })
    }
  }
  return opts
}

/**
 * Build an inline role editor Container.
 *
 * Returns a Container that renders a read-only role label (non-admins) or an
 * editable ComboBox + Save button (admins). The whole block stays inline and
 * is rebuilt by the host when the profile is re-fetched after a save.
 *
 * @param {object} opts
 * @param {object} opts.siteApi
 * @param {{ id: number, etag: string, email: string, role: string }|null} opts.profile
 * @param {Array<{ email: string, role: string }>} opts.profiles
 * @param {{ email: string, displayName: string }} opts.person
 * @param {boolean} opts.isAdmin
 * @param {function} opts.onSaved
 * @returns {Container}
 */
export function buildRoleEditor({ siteApi, profile, profiles, person, isAdmin, onSaved }) {
  const currentRole = (profile && profile.role) ? profile.role : ''

  if (!isAdmin) {
    // Non-admin: role is shown in the page's meta line; return an empty placeholder.
    return new Container([], { class: 'app-profile-role-wrap--hidden' })
  }

  // Admin: editable ComboBox + Save
  const roleOpts = deriveRoleOptions(profiles)
  const initialOpt = currentRole
    ? { label: currentRole, value: currentRole }
    : null
  const roleField = new FormField({ value: initialOpt })

  const roleCombo = new ComboBox(roleField, roleOpts, {
    allowCreate: true,
    allowFiltering: true,
    placeholder: 'Enter or choose a role...',
  })

  const saveBtn = new Button('Save', {
    variant: 'secondary',
    class: 'app-btn-secondary app-btn-secondary--row app-profile-role-save-btn',
  })

  saveBtn.setEventHandler('click', async () => {
    const opt = roleField.value
    const newRole = opt ? (typeof opt === 'string' ? opt : (opt.value || '')) : ''

    saveBtn.isLoading = true
    const loading = Toast.loading('Saving role...')
    try {
      let targetProfile = profile

      // If the person has no profile row yet, create one first (self-heal for admin edit)
      if (!targetProfile) {
        targetProfile = await ensureProfile(siteApi, person, profiles)
        if (!targetProfile) {
          loading.error('Could not create profile row. Please try again.')
          return
        }
      }

      await updateProfileRole(siteApi, targetProfile, newRole)
      loading.success('Role saved')

      try {
        await onSaved()
      } catch (cbErr) {
        console.error('[buildRoleEditor] onSaved callback failed', cbErr)
      }
    } catch (err) {
      console.error('[buildRoleEditor] save failed', { person, err })
      if (err?.name === 'ConcurrencyConflict') {
        loading.error('Profile was changed elsewhere. Please reload and try again.')
      } else {
        loading.error('Could not save role')
      }
      try {
        await onSaved()
      } catch (cbErr) {
        console.error('[buildRoleEditor] onSaved callback (error path) failed', cbErr)
      }
    } finally {
      if (saveBtn.isAlive) saveBtn.isLoading = false
    }
  })

  return new Container([
    new Text('Role', { type: 'span', class: 'app-profile-role-label' }),
    new Container([
      new Container([roleCombo], { class: 'app-profile-role-combo' }),
      saveBtn,
    ], { class: 'app-profile-role-edit-row' }),
  ], { class: 'app-profile-role-row app-profile-role-row--edit' })
}
