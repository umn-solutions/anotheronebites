/**
 * Shared identity block used in both the People tab and Scopes tab member rows.
 * Renders an initials avatar + name (optionally a clickable link) + muted email.
 *
 * @param {object} opts
 * @param {string} opts.displayName
 * @param {string} opts.email
 * @param {function} [opts.onNameClick] - when supplied the name renders as a Button link
 * @returns {Container} a Container with class `app-people-row-identity`
 */

import { Container, Text, Button } from '../libs/nofbiz/nofbiz.base.js'
import { initials } from './display-helpers.js'

export function buildPersonIdentity({ displayName, email, onNameClick }) {
  const avatarEl = new Container(
    [new Text(initials(displayName || email || '?'), { type: 'span' })],
    { class: 'app-people-avatar' }
  )

  const nameEl = onNameClick
    ? new Button(displayName || email, {
        variant: 'secondary',
        class: 'app-people-name-link',
        onClickHandler: onNameClick,
      })
    : new Text(displayName || email, { type: 'span', class: 'app-people-name' })

  const emailEl = new Text(email || '', { type: 'span', class: 'app-people-email' })

  return new Container([avatarEl, nameEl, emailEl], { class: 'app-people-row-identity' })
}
