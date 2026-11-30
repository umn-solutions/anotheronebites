/**
 * Setup-page module: Sync P4P Profiles button.
 *
 * Adds a "Sync P4P Profiles" button to the action-bar and wires it to
 * syncP4PProfiles() from utils/profiles.js. Progress is streamed to the
 * shared log panel.
 *
 * Usage: add one <script type="module"> tag in setup.html after index.js:
 *   <script src="../SiteAssets/setup/profiles-sync.js" type="module"></script>
 */

import { SiteApi } from '../app/libs/nofbiz/nofbiz.base.js'
import { log } from './log.js'
import { syncP4PProfiles } from '../app/utils/profiles.js'

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let busy = false

// ---------------------------------------------------------------------------
// DOM: inject button into the action-bar
// ---------------------------------------------------------------------------
const actionBar = document.querySelector('.action-bar')
if (actionBar) {
  const sep = document.createElement('div')
  sep.className = 'separator'

  const btn = document.createElement('button')
  btn.type = 'button'
  btn.id = 'btn-sync-profiles'
  btn.className = 'btn btn-secondary'
  btn.textContent = 'Sync P4P Profiles'

  actionBar.appendChild(sep)
  actionBar.appendChild(btn)

  btn.addEventListener('click', async () => {
    if (busy) return
    busy = true
    btn.disabled = true
    btn.textContent = '...'

    const logPanel = document.getElementById('log-panel')
    if (logPanel && !logPanel.classList.contains('open')) {
      logPanel.classList.add('open')
    }

    log('--- Sync P4P Profiles ---', 'info')

    const siteApi = new SiteApi()

    try {
      const result = await syncP4PProfiles(siteApi, {
        onProgress({ type, message }) {
          const logType = type === 'created' ? 'success' : type === 'failed' ? 'error' : 'info'
          log(message, logType)
        },
      })

      // Summary
      log(`P4P members found: ${result.p4pCount}`, 'info')
      log(`Already present: ${result.alreadyPresent}`, 'info')
      log(`Created: ${result.created.length}`, result.created.length > 0 ? 'success' : 'info')
      if (result.failed.length > 0) {
        log(`Failed: ${result.failed.length}`, 'error')
      }
      if (result.notInP4P.length > 0) {
        log(`Profiles not in P4P (${result.notInP4P.length}): ${result.notInP4P.map(p => p.displayName).join(', ')}`, 'info')
      }
      log('--- Sync complete ---', result.failed.length > 0 ? 'error' : 'success')
    } catch (err) {
      console.error('[profiles-sync] syncP4PProfiles threw unexpectedly', err)
      log(`Sync failed: ${err && err.message ? err.message : String(err)}`, 'error')
    } finally {
      busy = false
      btn.disabled = false
      btn.textContent = 'Sync P4P Profiles'
    }
  })
}
