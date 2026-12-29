// Rendu JavaScript de Sillage Native. Le moteur de crawl lance ce programme et lui parle par des tubes,
// une ligne JSON à la fois. WebKit reçoit une page déjà téléchargée, puis demande ses scripts au moteur,
// seul à parler au site. Mêmes règles que desktop/render.ts, qui fait ce travail avec Chromium.
import AppKit
import Network
import WebKit

/// Page à rendre, avec ce que ses scripts peuvent demander et le temps qu’ils ont pour finir.
struct Page: Decodable {
  let url: String
  let html: String
  let requests: Int
  let bytes: Int
  let ms: Double
  /// Agent d’un téléphone. La page s’affiche alors sur un petit écran.
  var agent: String?
}

/// Réponse du site. Sans statut, le moteur a refusé la demande ou le site n’a pas répondu.
struct Resource: Decodable {
  let status: Int?
  let type: String?
  let body: String?
}

struct Order: Decodable {
  let page: Page?
  let resource: Resource?
}

/// Demande d’une page. Le moteur choisit les en-têtes qu’il transmet au site.
struct Ask: Encodable {
  let url: String
  let headers: [String: String]
}

/// Une seule valeur par ligne.
struct Message: Encodable {
  var ready: Bool?
  var ask: Ask?
  var html: String?
  var failed: String?
}

struct Failure: Error {
  let reason: String
  init(_ reason: String) { self.reason = reason }
}

let policy = [
  // Ni boîte de dialogue, ni impression, ni téléchargement.
  "sandbox allow-scripts allow-same-origin",
  "default-src 'none'",
  // Alpine et les gabarits de Vue fabriquent leur code avec eval. Il n’a pas plus de droits que le leur.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'self'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
].joined(separator: "; ")
let maxOutput = 2 * 1024 * 1024
let computer = NSSize(width: 1280, height: 800)
/// Écran d’un téléphone courant, en points.
let phone = NSSize(width: 390, height: 844)
/// Un flux ouvert pour recharger la page pendant le développement. Il ne finit jamais.
let live = /^\/(?:browser-sync|socket\.io|sockjs-node|__webpack_hmr|_next\/webpack-hmr)(?:\/|$)/
let readable =
  /^(?:text|application)\/(?:javascript|ecmascript|x-javascript|json|plain|[a-z0-9.+-]+\+json)$/
/// Ces demandes préparent la page suivante. Elles ne changent rien à celle-ci.
let prefetches = ["Sec-Purpose", "Purpose", "Next-Router-Prefetch"]
/// Au-delà, un chemin redemandé est une interrogation régulière, et un ralentissement revient tout seul, comme
/// celui d’un carrousel. Ils ne retiennent plus la lecture.
let maxRepeats = 3

/// Nos scripts ont leur propre espace. La page ne voit ni leurs variables, ni ce relais.
let world = WKContentWorld.world(name: "Sillage")
/// Signale chaque image de la page. Un script qui l’occupe en fait perdre.
let pulse = """
  const beat = () => { webkit.messageHandlers.image.postMessage(0); requestAnimationFrame(beat) }
  requestAnimationFrame(beat)
  """
/// Écrire document.domain est une erreur dans un bac à sable, et le script de la page s’arrête là. Chrome
/// ignore cette écriture partout ailleurs.
let domain = "Object.defineProperty(Document.prototype, 'domain', { set() {} })"
/// Une page est au calme après 400 ms sans demande, avec au moins 10 images, soit 25 par seconde, et jamais
/// plus de 100 ms entre deux.
let calm = (time: Duration.milliseconds(400), frames: 10, pause: Duration.milliseconds(100))

/// Ces fonctions ouvrent leurs propres connexions, ou parlent à voix haute. LinkDNSPrefetchEnabled n’existe
/// que dans macOS 26. macOS 27 envoie cette recherche au mandataire fermé, plus bas.
let unwanted: Set = [
  "PeerConnectionEnabled", "WebTransportEnabled", "LinkPreconnect", "LinkPreconnectEarlyHintsEnabled",
  "LinkDNSPrefetchEnabled", "SpeculationRulesPrefetchEnabled", "SpeechSynthesisAPIEnabled",
]

/// WebKit ralentit une page cachée et n’y dessine rien. Cette fenêtre n’est jamais affichée, mais elle
/// répond qu’elle est visible. Les boîtes et les bulles demandées par la page n’ont donc nulle part où
/// apparaître.
final class Stage: NSWindow {
  override var isVisible: Bool { true }
  override var occlusionState: NSWindow.OcclusionState { .visible }
  override func order(_ place: NSWindow.OrderingMode, relativeTo other: Int) {}
  override func orderFront(_ sender: Any?) {}
  override func orderFrontRegardless() {}
  override func makeKeyAndOrderFront(_ sender: Any?) {}
  override func addChildWindow(_ child: NSWindow, ordered place: NSWindow.OrderingMode) {}
  override func beginSheet(
    _ sheet: NSWindow, completionHandler: ((NSApplication.ModalResponse) -> Void)? = nil
  ) {
    completionHandler?(.cancel)
  }
}

let refuse: @convention(block) (AnyObject, NSString) -> Bool = { _, _ in false }
/// Jamais libérée, donc la même pour toutes les pages.
let refusal = imp_implementationWithBlock(refuse)

/// WebKit réserve http et https à son propre réseau. Le temps de cet appel, il accepte qu’un programme
/// réponde à leur place.
@MainActor func answer(_ config: WKWebViewConfiguration, with handler: WKURLSchemeHandler) {
  let check = class_getClassMethod(WKWebView.self, #selector(WKWebView.handlesURLScheme(_:)))!
  let original = method_setImplementation(check, refusal)
  defer { method_setImplementation(check, original) }
  for scheme in ["https", "http"] { config.setURLSchemeHandler(handler, forURLScheme: scheme) }
}

@MainActor func disable(_ features: Set<String>, in preferences: WKPreferences) {
  let list = NSSelectorFromString("_features")
  let set = NSSelectorFromString("_setEnabled:forFeature:")
  guard WKPreferences.responds(to: list), preferences.responds(to: set),
    let known = (WKPreferences.self as AnyObject).perform(list)?.takeUnretainedValue() as? [NSObject]
  else { return }
  typealias Setter = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
  let call = unsafeBitCast(preferences.method(for: set), to: Setter.self)
  for feature in known where features.contains(feature.value(forKey: "key") as? String ?? "") {
    call(preferences, set, false, feature)
  }
}

/// Rien n’est écrit sur le disque, et la page suivante ne retrouve rien. Ce que le programme ne sert pas
/// lui-même part vers un port fermé, sans demande DNS.
@MainActor func sealed() -> WKWebsiteDataStore {
  let store = WKWebsiteDataStore.nonPersistent()
  var closed = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: 9))
  closed.allowFailover = false
  store.proxyConfigurations = [closed]
  return store
}

@MainActor func configuration(_ rules: WKContentRuleList, _ relay: Relay) -> WKWebViewConfiguration {
  let config = WKWebViewConfiguration()
  answer(config, with: relay)
  config.websiteDataStore = sealed()
  // WebKit se passe de mandataire pour localhost. Cette règle couvre les WebSocket.
  let content = config.userContentController
  content.add(rules)
  content.add(relay, contentWorld: world, name: "image")
  content.addUserScript(
    WKUserScript(source: pulse, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
  content.addUserScript(
    WKUserScript(source: domain, injectionTime: .atDocumentStart, forMainFrameOnly: true))
  config.upgradeKnownHostsToHTTPS = false
  config.mediaTypesRequiringUserActionForPlayback = .all
  config.allowsAirPlayForMediaPlayback = false
  let preferences = config.preferences
  preferences.inactiveSchedulingPolicy = .none
  preferences.javaScriptCanOpenWindowsAutomatically = false
  // Ce contrôle envoie parfois une empreinte de l’adresse à un service en ligne.
  preferences.isFraudulentWebsiteWarningEnabled = false
  disable(unwanted, in: preferences)
  return config
}

@MainActor final class Rendering: NSObject, WKURLSchemeHandler, WKNavigationDelegate, WKUIDelegate {
  private struct Request {
    let task: WKURLSchemeTask
    /// Un script lit des données, qui peuvent être un morceau de page. Sinon, la page charge un script.
    let data: Bool
    /// Interrogation régulière du serveur. Elle ne retient pas la lecture.
    let poll: Bool
  }

  private let page: Page
  private let address: URL
  private let read: (URLRequest) async -> Resource
  private let web: WKWebView
  private let stage: Stage
  private var waiting: [Request] = []
  /// Demande confiée au moteur. Elle disparaît d’ici si la page y renonce.
  private var current: Request?
  private var reading = false
  private var opened = false
  private var active = true
  private var count = 0
  /// Dernier signe de vie, qui repousse la lecture.
  private var latest = ContinuousClock.now
  /// Heures des dernières images.
  private var frames: [ContinuousClock.Instant] = []
  /// Ralentissements depuis la dernière demande ou réponse.
  private var stalls = 0
  private var asked: [String: Int] = [:]
  private var total = 0
  private var problem: String?
  private var loaded: CheckedContinuation<Void, Error>?

  init(_ page: Page, rules: WKContentRuleList, read: @escaping (URLRequest) async -> Resource) throws {
    // URL(string:) réécrit certains caractères. La page verrait alors une autre adresse.
    guard
      let address = NSURL(absoluteURLWithDataRepresentation: Data(page.url.utf8), relativeTo: nil) as URL?,
      ["http", "https"].contains(address.scheme)
    else { throw Failure("adresse") }
    self.page = page
    self.address = address
    self.read = read
    let screen = page.agent == nil ? computer : phone
    let frame = NSRect(origin: .zero, size: screen)
    let relay = Relay()
    web = WKWebView(frame: frame, configuration: configuration(rules, relay))
    web.customUserAgent = page.agent
    stage = Stage(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
    super.init()
    relay.target = self
    stage.isReleasedWhenClosed = false
    stage.contentView = web
    web.navigationDelegate = self
    web.uiDelegate = self
  }

  func run() async throws -> String {
    defer { close() }
    let headers = [
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": policy,
      "X-DNS-Prefetch-Control": "off",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    ]
    let response = HTTPURLResponse(
      url: address, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
    try await withCheckedThrowingContinuation { continuation in
      loaded = continuation
      web.loadSimulatedRequest(
        URLRequest(url: address), response: response, responseData: Data(page.html.utf8))
    }
    // Laisser finir l’hydratation. Un module à peine lu en demande souvent d’autres, ou change la page.
    // Une page qui charge ou calcule sans fin est prise à la première pause, passé un quart du temps
    // prévu.
    touch()
    let patience = latest + .milliseconds(page.ms / 4)
    repeat {
      try await Task.sleep(for: .milliseconds(20))
    } while !waiting.isEmpty || reading || (busy && .now < patience)
    if let problem { throw Failure(problem) }
    // Sans image, une partie des applications n’affiche rien. macOS en fournit même quand l’écran ne
    // répond plus.
    guard !frames.isEmpty else { throw Failure("images") }
    // Une page qui mène ailleurs n’est plus celle que le moteur a demandée. Une ancre reste sur place.
    guard web.url.map(withoutFragment) == address.absoluteString else { throw Failure("navigation") }
    let code = "(() => { const s = document.documentElement.outerHTML; return s.length > \(maxOutput) ? null : s })()"
    let result = try await web.evaluateJavaScript(code, contentWorld: world)
    guard let html = result as? String, html.utf8.count <= maxOutput else { throw Failure("taille") }
    return html
  }

  private var busy: Bool {
    let now = ContinuousClock.now
    let start = now - calm.time
    return latest > start || frames.count < calm.frames || frames[0] < start
      || now - frames.last! > calm.pause
  }

  /// Le chargement, une demande ou une réponse repoussent la lecture.
  private func touch() { (latest, stalls) = (.now, 0) }

  fileprivate func drew() {
    let now = ContinuousClock.now
    // Un calcul ou un Mac chargé a tout retardé. Les demandes prévues entre-temps partent maintenant.
    if let last = frames.last, now - last > calm.pause, stalls < maxRepeats {
      stalls += 1
      latest = now
    }
    if frames.count == calm.frames { frames.removeFirst() }
    frames.append(now)
  }

  private func close() {
    active = false
    web.navigationDelegate = nil
    web.uiDelegate = nil
    web.stopLoading()
    stage.contentView = nil
    stage.close()
  }

  /// Le premier obstacle explique les suivants.
  private func fail(_ reason: String) { problem = problem ?? reason }

  private func withoutFragment(_ url: URL) -> String {
    String(url.absoluteString.prefix { $0 != "#" })
  }

  private func sameOrigin(_ url: URL) -> Bool {
    let port = { (url: URL) in url.port ?? (url.scheme == "https" ? 443 : 80) }
    return url.scheme == address.scheme && url.host() == address.host() && port(url) == port(address)
      && url.user() == nil && url.password() == nil
  }

  // MARK: Demandes de la page

  func webView(_ web: WKWebView, start task: any WKURLSchemeTask) {
    let header = { task.request.value(forHTTPHeaderField: $0) ?? "" }
    let destination = header("Sec-Fetch-Dest")
    guard active, let url = task.request.url, task.request.httpMethod == "GET", sameOrigin(url),
      ["", "script", "empty"].contains(destination), header("Accept") != "text/event-stream",
      prefetches.allSatisfy({ header($0).isEmpty })
    else { return send(nil, to: task) }
    let path = url.path(percentEncoded: true)
    guard path.prefixMatch(of: live) == nil else { return send(nil, to: task) }
    count += 1
    guard count <= page.requests, total < page.bytes else {
      fail("plafond")
      return send(nil, to: task)
    }
    asked[path, default: 0] += 1
    let request = Request(task: task, data: destination == "empty", poll: asked[path]! > maxRepeats)
    if !request.poll { touch() }
    waiting.append(request)
    next()
  }

  func webView(_ web: WKWebView, stop task: any WKURLSchemeTask) {
    waiting.removeAll { $0.task === task }
    if current?.task === task { current = nil }
  }

  /// Une demande à la fois. Le moteur espace déjà ses requêtes.
  private func next() {
    guard active, !reading, !waiting.isEmpty else { return }
    let request = waiting.removeFirst()
    current = request
    reading = true
    Task {
      let resource = await read(request.task.request)
      reading = false
      if !request.poll { touch() }
      let body = resource.body ?? ""
      total += body.utf8.count
      let type = (resource.type ?? "").prefix { $0 != ";" }
        .trimmingCharacters(in: .whitespaces).lowercased()
      let known = type.wholeMatch(of: readable) != nil || (request.data && type == "text/html")
      let valid = resource.status == 200 && total <= page.bytes && known
      if !valid { fail("ressource") }
      if active, current?.task === request.task { send(valid ? (type, body) : nil, to: request.task) }
      current = nil
      next()
    }
  }

  private func send(_ content: (type: String, body: String)?, to task: any WKURLSchemeTask) {
    var headers = ["Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"]
    if let content { headers["Content-Type"] = content.type + "; charset=utf-8" }
    task.didReceive(
      HTTPURLResponse(
        url: task.request.url!, statusCode: content == nil ? 403 : 200, httpVersion: "HTTP/1.1",
        headerFields: headers)!)
    task.didReceive(Data((content?.body ?? "").utf8))
    task.didFinish()
  }

  // MARK: Navigation

  func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction) async
    -> WKNavigationActionPolicy
  {
    guard let url = action.request.url, action.targetFrame?.isMainFrame == true else { return .cancel }
    if !opened {
      opened = true
      return .allow
    }
    // Une ancre ne recharge rien. Certaines applications y rangent leur route.
    let anchor = url.fragment != nil && withoutFragment(url) == web.url.map(withoutFragment)
    if anchor, action.navigationType != .reload { return .allow }
    // Un courriel, un appel ou un téléchargement laisse la page en place.
    if ["http", "https"].contains(url.scheme), !action.shouldPerformDownload { fail("navigation") }
    return .cancel
  }

  func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) { finish(nil) }
  func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
    finish(error)
  }
  func webView(
    _ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error
  ) {
    finish(error)
  }
  func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
    fail("arrêt de WebKit")
    finish(Failure("arrêt de WebKit"))
  }
  private func finish(_ error: (any Error)?) {
    guard let loaded else { return }
    self.loaded = nil
    if let error { loaded.resume(throwing: error) } else { loaded.resume() }
  }

  // Sans réponse, WebKit poserait lui-même la question à l’écran.
  func webView(
    _ web: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
    initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType
  ) async -> WKPermissionDecision { .deny }
}

/// La configuration garde ce relais en vie. Une référence directe à la page la retiendrait en mémoire.
@MainActor final class Relay: NSObject, WKURLSchemeHandler, WKScriptMessageHandler {
  weak var target: Rendering?
  func userContentController(_ content: WKUserContentController, didReceive message: WKScriptMessage) {
    target?.drew()
  }
  func webView(_ web: WKWebView, start task: any WKURLSchemeTask) {
    target?.webView(web, start: task)
  }
  func webView(_ web: WKWebView, stop task: any WKURLSchemeTask) { target?.webView(web, stop: task) }
}

// MARK: Dialogue avec le moteur

/// Le moteur est parti sans ranger. Sillage a été quitté pendant un rendu, ou s’est arrêté tout seul.
func leave() -> Never {
  let home = URL(filePath: NSHomeDirectory())
  if home.lastPathComponent.hasPrefix("sillage-rendu-") { try? FileManager.default.removeItem(at: home) }
  exit(0)
}

/// Lit les ordres sur un fil à part, car WebKit occupe le principal. Écrite dans un bloc plus bas, cette
/// lecture serait rattachée au fil principal par Swift 6.1 et 6.2, qui arrêteraient le programme.
func listen() {
  let decoder = JSONDecoder()
  while let line = readLine() {
    guard let order = try? decoder.decode(Order.self, from: Data(line.utf8)) else { exit(1) }
    DispatchQueue.main.async { service.receive(order) }
  }
  leave()
}

@MainActor final class Service {
  private var answer: CheckedContinuation<Resource, Never>?
  private var rules: WKContentRuleList!

  func send(_ message: Message) {
    let line = try! JSONEncoder().encode(message) + Data("\n".utf8)
    do { try FileHandle.standardOutput.write(contentsOf: line) } catch { leave() }
  }

  func receive(_ order: Order) {
    if let resource = order.resource {
      answer?.resume(returning: resource)
      answer = nil
    } else if let page = order.page {
      Task { await render(page) }
    }
  }

  private func ask(_ request: URLRequest) async -> Resource {
    let url = String(request.url!.absoluteString.prefix { $0 != "#" })
    return await withCheckedContinuation { continuation in
      answer = continuation
      send(Message(ask: Ask(url: url, headers: request.allHTTPHeaderFields ?? [:])))
    }
  }

  private func render(_ page: Page) async {
    // Un script peut occuper WebKit pour toujours. Le moteur relancera un programme neuf.
    let deadline = DispatchWorkItem { exit(1) }
    DispatchQueue.main.asyncAfter(deadline: .now() + page.ms / 1000, execute: deadline)
    defer { deadline.cancel() }
    do {
      let html = try await Rendering(page, rules: rules, read: ask).run()
      send(Message(html: html))
    } catch {
      send(Message(failed: (error as? Failure)?.reason ?? "chargement"))
    }
  }

  /// Une page d’essai. Si une version de macOS changeait ces règles, aucune page du site ne serait lue.
  func start() async -> Bool {
    let blocked = #"[{"trigger":{"url-filter":"^wss?:"},"action":{"type":"block"}}]"#
    guard
      let list = try? await WKContentRuleListStore.default().compileContentRuleList(
        forIdentifier: "Sillage", encodedContentRuleList: blocked)
    else { return false }
    rules = list
    let html = #"<title></title><script src="/essai.js"></script>"#
    let script = "document.title = [origin, typeof RTCPeerConnection].join(' ')"
    let page = Page(url: "https://sillage.invalid/", html: html, requests: 1, bytes: 1024, ms: 10_000)
    let result = try? await Rendering(page, rules: list) { _ in
      Resource(status: 200, type: "text/javascript", body: script)
    }.run()
    return result?.contains("<title>https://sillage.invalid undefined</title>") ?? false
  }
}

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
// Sans fenêtre à l’écran, macOS ralentirait ce programme.
let activity = ProcessInfo.processInfo.beginActivity(options: .userInitiated, reason: "Rendu d’une page")
let service = Service()
let report = CommandLine.arguments.last == "pdf" ? Report() : nil
Task {
  if report == nil {
    let ready = await service.start()
    service.send(Message(ready: ready))
    if !ready { exit(1) }
  }
  Thread.detachNewThread(listen)
}
app.run()
