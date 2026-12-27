// Chargé avant Sillage. La fenêtre d’essai reste invisible pour la personne.
require('../../../tooling/discret.cjs')
const { app } = require('electron')
// Sillage a rempli PATH et n’a pas encore ouvert sa fenêtre. Il n’y trouvera ni Codex ni Claude Code.
// Leurs comptes ne servent pas aux essais.
app.whenReady().then(() => (process.env.PATH = process.env.HOME))
