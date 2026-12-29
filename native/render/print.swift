// Rapport PDF de Sillage Native. Le moteur laisse rapport.html dans le dossier personnel de ce programme, qui
// écrit rapport.pdf à côté puis s’arrête. Le document est complet. Rien n’est exécuté ni demandé.
import AppKit
import WebKit

/// Une feuille A4, en points, avec les marges que src/report.ts demande à Chromium.
let paper = NSSize(width: 595.28, height: 841.89)
let margin = 16 / 25.4 * 72

@MainActor final class Report: NSObject, WKNavigationDelegate {
  private let web: WKWebView
  private let stage: Stage
  private let home = URL(filePath: NSHomeDirectory())

  override init() {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = sealed()
    config.defaultWebpagePreferences.allowsContentJavaScript = false
    disable(unwanted, in: config.preferences)
    config.preferences.shouldPrintBackgrounds = true
    // La largeur imprimée, en pixels CSS. Plus étroite, la page prendrait la mise en page d’un téléphone.
    let frame = NSRect(x: 0, y: 0, width: (paper.width - 2 * margin) * 96 / 72, height: 1000)
    web = WKWebView(frame: frame, configuration: config)
    stage = Stage(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
    super.init()
    stage.isReleasedWhenClosed = false
    stage.contentView = web
    web.navigationDelegate = self
    guard let html = try? String(contentsOf: home.appending(path: "rapport.html"), encoding: .utf8)
    else { exit(1) }
    web.loadHTMLString(html, baseURL: nil)
  }

  func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
    // WebKit ne connaît pas encore le titre de la page. Le document, si.
    Task { print(title: try? await web.evaluateJavaScript("document.title") as? String) }
  }

  private func print(title: String?) {
    let info = NSPrintInfo()
    info.paperSize = paper
    (info.topMargin, info.bottomMargin) = (margin, margin)
    (info.leftMargin, info.rightMargin) = (margin, margin)
    info.horizontalPagination = .fit
    info.isHorizontallyCentered = false
    info.isVerticallyCentered = false
    info.jobDisposition = .save
    info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = home.appending(path: "rapport.pdf")
    let job = web.printOperation(with: info)
    job.showsPrintPanel = false
    job.showsProgressPanel = false
    job.jobTitle = title
    // WebKit laisse cette vue sans taille. Elle n’imprimerait rien.
    job.view?.frame = web.bounds
    job.runModal(for: stage, delegate: self, didRun: #selector(printed), contextInfo: nil)
  }

  /// AppKit répond depuis un fil à lui.
  @objc nonisolated func printed(
    _ job: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?
  ) { exit(success ? 0 : 1) }

  func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { exit(1) }
  func webViewWebContentProcessDidTerminate(_ web: WKWebView) { exit(1) }
}
