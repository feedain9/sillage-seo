// Chargé avant Sillage pendant un essai. La personne travaille peut-être sur ce Mac : la fenêtre
// reste active, mais elle ne la voit pas, ne la trouve pas sous sa souris et ne la ferme pas.
const { app, Notification } = require('electron')
app.setActivationPolicy('prohibited')
// Personne ne reçoit les notifications d’un essai. Il les relit ici.
globalThis.events = []
Notification.prototype.show = function () {
  globalThis.events.push(`notification « ${this.title} » → ${this.body}`)
}
app.on('browser-window-created', (_event, window) => {
  window.setOpacity(0)
  window.setIgnoreMouseEvents(true)
  window.setHiddenInMissionControl(true)
})
