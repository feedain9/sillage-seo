// Expose only in-memory data. Neither shell registers an application bridge.
window.sillage = Object.freeze({
  pending: async () => null,
  list: async () => [],
  open: async () => ({ id: 0, data: __DEMO__ }),
  providers: async () => [],
  schedule: async () => [],
  onSchedule: () => () => {},
  progress: () => () => {},
})

// Both engines notify their native shell through the document title.
const observer = new MutationObserver(() => {
  const rows = document.querySelectorAll('button.row')
  if (rows.length !== 24) return
  observer.disconnect()
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (rows[0].isConnected && rows[0].getBoundingClientRect().height > 0) {
        document.title = 'SILLAGE_BENCH_READY'
      }
    }),
  )
})
observer.observe(document.getElementById('root'), { childList: true, subtree: true })
