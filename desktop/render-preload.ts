import { webFrame } from 'electron'

// Écrire document.domain est une erreur dans un bac à sable, et le script de la page s’arrête là. Chrome
// ignore cette écriture partout ailleurs.
void webFrame.executeJavaScript("Object.defineProperty(Document.prototype, 'domain', { set() {} })")
