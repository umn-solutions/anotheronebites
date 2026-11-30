import { Container, Text, Button, Router } from '../libs/nofbiz/nofbiz.base.js'

/**
 * Returns a quiet centered empty-state container for access refusals and
 * not-found items. Keeps the page functional (no crash dialog) and gives the
 * user a clear next action.
 *
 * @param {string} description - Sentence explaining why access is denied or
 *   that the item was not found. Shown below the fixed heading.
 * @returns {Container}
 */
export function createNoAccessView(description) {
  return new Container([
    new Text('You don\'t have access', { type: 'h2', class: 'app-no-access__heading' }),
    new Text(description, { type: 'p', class: 'app-no-access__description' }),
    new Button('Back to home', {
      variant: 'secondary',
      onClickHandler: () => Router.navigateTo('/'),
    }),
  ], { class: 'app-no-access' })
}
