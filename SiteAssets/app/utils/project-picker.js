/**
 * Project picker Dialog.
 *
 * Used by the profile page and the admin People tab when adding a new
 * allocation for a person. Shows a searchable list of open (non-closed)
 * projects, with projects where the person is involved listed first.
 *
 * HOST CONTRACT
 * =============
 * 1. Create the picker once per host:
 *      const picker = createProjectPicker()
 * 2. Include picker.dialog in the route's returned component array:
 *      return [...otherComponents, picker.dialog, editor.dialog]
 * 3. Call picker.open(params) from button click handlers.
 *
 * @example
 * const picker = createProjectPicker()
 * addBtn.onClickHandler = () =>
 *   picker.open({
 *     projects: openVisibleProjects,
 *     person: { email, displayName },
 *     allocations: normalizedAllocs,
 *     onPicked: (project, existingRows) => editor.open({ project, person, rows: existingRows, onSaved })
 *   })
 */

import {
  Container, Text, Button, FormField, TextInput, Dialog,
} from '../libs/nofbiz/nofbiz.base.js'
import { getProjectInvolvement } from './involvement.js'
import { statusClass } from './project-card.js'

// Dispose helper -- guards against double-dispose after field is reused
function safeDispose(field) {
  if (field && !field.isDisposed) field.dispose()
}

/**
 * Create a reusable project picker Dialog.
 *
 * @returns {{ dialog: Dialog, open: Function }}
 */
export function createProjectPicker() {
  let _prevSearchField = null

  // Static content wrapper -- rebuilt on every open() via .children setter
  const contentWrapper = new Container([], { class: 'app-picker__content' })

  const cancelBtn = new Button('Cancel', {
    variant: 'secondary',
    class: 'app-btn-secondary',
  })

  const dialog = new Dialog({
    title: 'Select a project',
    class: 'app-modal-shell',
    closeOnFocusLoss: false,
    content: [contentWrapper, new Container([cancelBtn], { class: 'app-picker__footer' })],
  })

  cancelBtn.setEventHandler('click', () => dialog.close())

  /**
   * Open the project picker.
   *
   * @param {object} params
   * @param {object[]} params.projects - Open, visible (non-closed) projects
   * @param {{ email: string, displayName: string }} params.person
   * @param {Array<import('./allocations.js').NormalizedAllocation>} params.allocations
   *   Normalized allocation rows; used to find existing rows for this person per project.
   * @param {function(project: object, existingRows: object[]): void} params.onPicked
   */
  function open({ projects, person, allocations, onPicked }) {
    // Dispose the previous search field to clear its subscribers
    safeDispose(_prevSearchField)

    const personEmail = (person.email || '').toLowerCase()

    // Split projects: involved first, then others
    const involved = projects.filter(p =>
      getProjectInvolvement(p, personEmail).length > 0 ||
      allocations.some(a => a.projectUUID === p.UUID && a.email === personEmail)
    )
    const involvedUUIDs = new Set(involved.map(p => p.UUID))
    const others = projects.filter(p => !involvedUUIDs.has(p.UUID))

    function pickProject(project) {
      const existingRows = allocations.filter(
        a => a.projectUUID === project.UUID && a.email === personEmail
      )
      dialog.close()
      try {
        onPicked(project, existingRows)
      } catch (err) {
        console.error('[ProjectPicker] onPicked callback threw', err)
      }
    }

    function buildProjectRow(project) {
      const btn = new Button(project.Title, {
        variant: 'ghost',
        class: 'app-picker__project-btn',
      })
      btn.setEventHandler('click', () => pickProject(project))

      const statusEl = new Text(project.Status || '', {
        type: 'span',
        class: statusClass(project.Status || ''),
      })

      return new Container([btn, statusEl], { class: 'app-picker__project-row' })
    }

    function buildList(query) {
      const q = (query || '').toLowerCase().trim()
      const filterFn = q
        ? p => (p.Title || '').toLowerCase().includes(q)
        : () => true

      const listChildren = []

      const filteredInvolved = involved.filter(filterFn)
      const filteredOthers = others.filter(filterFn)

      if (filteredInvolved.length > 0) {
        listChildren.push(
          new Text('Involved projects', { type: 'h5', class: 'app-picker__group-label' })
        )
        filteredInvolved.forEach(p => listChildren.push(buildProjectRow(p)))
      }

      if (filteredOthers.length > 0) {
        listChildren.push(
          new Text('Other projects', { type: 'h5', class: 'app-picker__group-label' })
        )
        filteredOthers.forEach(p => listChildren.push(buildProjectRow(p)))
      }

      if (listChildren.length === 0) {
        listChildren.push(
          new Text('No projects match your search.', { type: 'p', class: 'app-cap-empty-text' })
        )
      }

      return listChildren
    }

    // Fresh search field (rebuilds on every open to avoid stale inputs)
    const searchField = new FormField({ value: '' })
    _prevSearchField = searchField

    const searchInput = new TextInput(searchField, { placeholder: 'Search projects...' })

    const listContainer = new Container(buildList(''), { class: 'app-picker__list' })

    searchField.subscribe(() => {
      if (searchField.isDisposed) return
      listContainer.children = buildList(searchField.value)
    })

    contentWrapper.children = [
      new Container([
        new Text(`Adding allocation for ${person.displayName || person.email}`, {
          type: 'p', class: 'app-picker__subtitle',
        }),
        searchInput,
      ], { class: 'app-picker__header' }),
      listContainer,
    ]

    dialog.open()
  }

  return { dialog, open }
}
