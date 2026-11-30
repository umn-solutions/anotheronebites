/**
 * URL query-parameter utilities.
 *
 * Not tied to any specific feature -- usable by any route or utility that needs
 * to read and clean up pre-hash query parameters.
 */

/**
 * Read a query parameter from the current URL and strip it immediately.
 *
 * SPARC's Router uses fragment-only URLs (`#/path`) for navigation. A
 * fragment-only URL is treated as relative by the browser, inheriting the
 * existing `?search` portion. This means a `?draftId=1` appended by Resume
 * survives every subsequent `Router.navigateTo()` call and leaks back into
 * the same create form on the next visit.
 *
 * Fix: read the param then do a `history.replaceState` with the full page
 * path so the query string is gone before any further navigation happens.
 *
 * @param {string} paramName - The query-string key to read and consume.
 * @returns {string|null} The param value, or null if not present.
 */
export function consumeQueryParam(paramName) {
  const params = new URLSearchParams(window.location.search)
  const value = params.get(paramName)
  if (value !== null) {
    params.delete(paramName)
    const search = params.toString()
    // Replace the browser URL with the full page path (not just the fragment)
    // so the stripped search is authoritative for all subsequent navigations.
    history.replaceState(
      history.state,
      '',
      `${location.pathname}${search ? `?${search}` : ''}${location.hash}`,
    )
  }
  return value
}
