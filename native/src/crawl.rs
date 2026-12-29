//! A complete crawl runs on the blocking worker. Only UI progress and the final
//! snapshot leave Rust. Network and simulated responses use the same pipeline.
pub use crate::checkpoint::{clear, pending};
use crate::checkpoint::{now, Checkpoint, Restore, Settings, MAX_BYTES, VERSION};
use crate::frontier::{Job, State};
use crate::http::{
    inflate, lookup, size_limit, start_url, web_address, Error, Http, Identity, Kind, Network,
    Reply, MAX_BYTES as MAX_BODY,
};
use crate::robots::{self, Access, Rules};
use crate::scope::{Cleaner, Folders, Options};
use crate::server::{check_login, home, locked, served, Links, Server};
use crate::{html, html::technical::Found, prose, sitemap};
use encoding_rs::{Encoding, UTF_8};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::{BTreeSet, HashSet};
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use url::Url;

#[path = "crawl_links.rs"]
mod outbound;
#[path = "crawl_render.rs"]
mod render;
#[path = "crawl_resources.rs"]
mod resources;
#[path = "crawl_server.rs"]
mod start;
use outbound::Outbound;
use render::Renderer;
use resources::Resources;

const PAUSED: &str = "Crawl suspendu.";
const INVALID: &str = "Paramètres de crawl invalides.";
const INVALID_SCOPE: &str = "Réglages des pages à lire invalides.";
type Fetch<'a> = dyn FnMut(&Url, Kind) -> Result<Reply, Error> + 'a;

/// Pourquoi la visite n’a rien pu lire. Mêmes messages que failure() dans src/coverage.ts.
fn failure(error: &str, server: Option<&str>) -> String {
    match (error, server) {
        ("robots-unavailable", Some(origin)) => {
            format!("{origin} ne répond pas, ou son robots.txt est illisible ou demande un délai trop long.")
        }
        ("robots-unavailable", None) => {
            "Le site ne répond pas, ou son robots.txt est illisible ou demande un délai trop long."
                .into()
        }
        ("tls", Some(origin)) => format!("Le certificat HTTPS de {origin} n’est pas vérifiable."),
        ("tls", None) => "Le certificat HTTPS du site n’est pas vérifiable.".into(),
        ("size", _) => "La première page dépasse 2 Mio, la limite de lecture de Sillage.".into(),
        _ => "Impossible de lire la première page. Vérifie son adresse.".into(),
    }
}

/// Le site n’a rien laissé lire sans le bon mot de passe.
fn refusal(start: &Url, links: Option<&Links>, sent: bool) -> String {
    let contacted = links.map_or(start, |links| &links.server);
    locked(&contacted.origin().ascii_serialization(), sent)
}

/// Réglages contrôlés d’une visite. Avec un serveur, les pages gardent l’adresse du site.
struct Plan {
    opts: Settings,
    start: Url,
    links: Option<Links>,
    cleaner: Cleaner,
    /// Page de départ, puis celles de la liste.
    first: Vec<String>,
}

/// login accompagne une visite neuve comme une reprise. Il n’est écrit nulle part.
fn config(path: Option<&Path>, args: Option<&Value>, login: Option<&str>) -> Result<Plan, String> {
    let mut opts = if let Some(args) = args {
        let given = |key: &str| args[2].get(key).filter(|v| !v.is_null());
        let flag = |key: &str| given(key).map_or(Ok(false), |v| v.as_bool().ok_or(INVALID));
        let scope = given("scope").map(Options::deserialize).transpose();
        let scope = scope.map_err(|_| INVALID_SCOPE)?;
        if scope.as_ref().is_some_and(|scope| !scope.valid()) {
            return Err(INVALID_SCOPE.into());
        }
        if given("sitemap").is_some_and(|s| !s.is_string()) {
            return Err(INVALID.into());
        }
        let server = given("server").map(Server::deserialize).transpose();
        Settings {
            seed: args[0].as_str().ok_or(INVALID)?.into(),
            limit: args[1].as_u64().ok_or(INVALID)? as usize,
            javascript: args[2]["javascript"].as_bool().ok_or(INVALID)?,
            sitemap: args[2]["sitemap"].as_str().map(String::from),
            resources: flag("resources")?,
            external: flag("external")?,
            mobile: flag("mobile")?,
            login: login.is_some(),
            scope: scope.filter(|scope| *scope != Options::default()),
            server: server.map_err(|_| INVALID)?,
        }
    } else {
        let mut saved = pending(path.ok_or(INVALID)?)?;
        let fields = saved.as_object_mut().ok_or("Aucun crawl à reprendre.")?;
        // La version est contrôlée à l’ouverture du point de reprise.
        for name in ["total", "outdated"] {
            fields.remove(name);
        }
        serde_json::from_value(saved).map_err(|_| INVALID)?
    };
    if !(1..=10_000).contains(&opts.limit) {
        return Err("La limite doit être un entier de 1 à 10 000.".into());
    }
    let (start, links) = match &opts.server {
        Some(server) => served(&opts.seed, server).map(|(start, links)| (start, Some(links)))?,
        None => (start_url(&opts.seed)?, None),
    };
    let scope = opts.scope.clone().unwrap_or_default();
    let cleaner = Cleaner::new(&scope);
    let start = cleaner.clean(start);
    opts.seed = start.to_string();
    if opts.login {
        let origin = start.origin().ascii_serialization();
        let (origin, network) = match &opts.server {
            Some(server) => (&server.origin, server.network),
            None => (&origin, Network::Public),
        };
        let needed = "Ce crawl a besoin de l’identifiant et du mot de passe du site.";
        check_login(login.ok_or(needed)?, origin, network)?;
    }
    let mut first = vec![opts.seed.clone()];
    if let Some(list) = &scope.list {
        let folders = Folders::new(&scope, &start);
        let site = start.origin().ascii_serialization();
        let mut known = HashSet::from([opts.seed.clone()]);
        for path in list {
            let url = web_address(&format!("{site}{path}"))
                .map(|url| home(links.as_ref(), url))
                .filter(|url| url.origin() == start.origin())
                .map(|url| String::from(cleaner.clean(url)))
                .filter(|url| folders.keep(url, false));
            first.extend(url.filter(|url| known.insert(url.clone())));
        }
    }
    if first.len() > opts.limit {
        return Err(format!(
            "La liste demande {} URL avec la page de départ. Augmente la limite, fixée à {}.",
            first.len(),
            opts.limit
        ));
    }
    if let Some(raw) = &opts.sitemap {
        let xml = web_address(raw)
            .map(|url| home(links.as_ref(), url))
            .filter(|url| url.origin() == start.origin())
            .ok_or("Le sitemap doit avoir la même origine que le site.")?;
        opts.sitemap = Some(xml.into());
    }
    Ok(Plan {
        opts,
        start,
        links,
        cleaner,
        first,
    })
}

/// Réglages d’une visite à venir, contrôlés et écrits comme à son lancement.
pub(crate) fn settings(args: &Value) -> Result<Settings, String> {
    config(None, Some(args), None).map(|plan| plan.opts)
}

/// Pause entre deux requêtes d’un même site.
struct Pace {
    delay: Duration,
    last: Option<Instant>,
}

impl Pace {
    /// Sur cet ordinateur, rien à ménager. Un site en ligne reçoit deux requêtes par seconde.
    fn on(network: Network) -> Self {
        let delay = if network == Network::Local { 0 } else { 500 };
        Self {
            delay: Duration::from_millis(delay),
            last: None,
        }
    }

    fn slow(&mut self, ms: u64) {
        self.delay = self.delay.max(Duration::from_millis(ms));
    }

    fn wait(&mut self, cancelled: &dyn Fn() -> bool) -> Result<(), Error> {
        if let Some(last) = self.last {
            while let Some(left) = self.delay.checked_sub(last.elapsed()) {
                if cancelled() {
                    return Err(Error::Cancelled);
                }
                std::thread::sleep(left.min(Duration::from_millis(25)));
            }
        }
        self.last = Some(Instant::now());
        Ok(())
    }
}

struct Transport<'a> {
    read: &'a mut Fetch<'a>,
    cancelled: &'a dyn Fn() -> bool,
    pace: Pace,
    live: bool,
    network: Network,
    stop: Option<&'static str>,
    /// Adresse à laquelle le serveur a disparu. Aucune autre requête ne partira.
    gone: Option<Url>,
    /// Avec un serveur, les pages gardent l’adresse du site et les requêtes prennent la sienne.
    links: Option<&'a Links>,
    /// Chaque requête porte un identifiant et un mot de passe.
    login: bool,
}

/// Ce que robots.txt permet à cette visite.
struct Robots {
    rules: Rules,
    /// Faux quand le fichier ne vaut que pour ce serveur, ou reste illisible.
    published: bool,
    /// Relevé conservé avec la page de départ.
    site: Option<Value>,
}

impl Robots {
    /// Sans règles attribuées au site en ligne, l’accès des moteurs reste inconnu.
    fn evaluate(&self, url: &Url) -> Access {
        let mut access = self.rules.evaluate(url);
        if !self.published {
            access.bots = Rules::unknown();
            access.blocked.clear();
        }
        access
    }
}

impl<'a> Transport<'a> {
    fn new(
        read: &'a mut Fetch<'a>,
        cancelled: &'a dyn Fn() -> bool,
        live: bool,
        network: Network,
    ) -> Self {
        Self {
            read,
            cancelled,
            pace: Pace::on(network),
            live,
            network,
            stop: None,
            gone: None,
            links: None,
            login: false,
        }
    }

    fn get(&mut self, url: &Url, kind: Kind) -> Result<Reply, Error> {
        if self.stop.is_some() || self.gone.is_some() {
            return Err(Error::Fetch);
        }
        if self.live {
            self.pace.wait(self.cancelled)?;
        }
        if (self.cancelled)() {
            return Err(Error::Cancelled);
        }
        let address = match self.links {
            Some(links) => links.address(url).ok_or(Error::Fetch)?,
            None => url.clone(),
        };
        let reply = (self.read)(&address, kind);
        if let Err(Error::Gone) = reply {
            self.gone = Some(address);
        }
        let mut reply = reply?;
        // Pages, robots.txt, sitemaps et fichiers lisent tous leur destination dans cet en-tête.
        // Un en-tête vide ne mène nulle part : le résoudre donnerait l’adresse de départ.
        if let Some((links, location)) = self.links.zip(reply.headers.get_mut("location")) {
            let target = (!location.trim().is_empty())
                .then(|| url.join(location).ok())
                .flatten();
            if let Some(target) = target.and_then(|url| links.home(&url)) {
                *location = target.into();
            }
        }
        // Un fichier en panne ne dit rien du site entier. Resources::check en tient compte.
        self.stop = match reply.status {
            429 if kind != Kind::File => Some("rate-limit"),
            503 if kind != Kind::File => Some("unavailable"),
            _ => None,
        };
        if reply.body.len() > size_limit(kind, self.network) {
            return Err(Error::Size);
        }
        Ok(reply)
    }

    /// Règles et relevé du fichier, absents quand il ne peut pas être lu.
    fn published(&mut self, start: &Url) -> Result<Option<(Rules, Value)>, Error> {
        let mut url = start.join("/robots.txt").map_err(|_| Error::Fetch)?;
        for _ in 0..=5 {
            let reply = self.get(&url, Kind::Resource)?;
            let text = match reply.status {
                401 => return Err(Error::Locked),
                404 | 410 => "".into(),
                200..=299 => decode(&reply.body, "")?,
                status => {
                    let next = location(&url, &reply).filter(|_| redirect(status));
                    let Some(next) = next.filter(|next| next.origin() == start.origin()) else {
                        break;
                    };
                    url = next;
                    continue;
                }
            };
            let report = robots::report(reply.status, &text);
            return Ok(Some((Rules::parse(start, &text), report)));
        }
        Ok(None)
    }

    fn refusal(&self, start: &Url) -> String {
        refusal(start, self.links, self.login)
    }

    /// Les pages restantes attendent une reprise. Elles n’ont pas échoué.
    fn check_presence(&self, server: Option<&Server>) -> Result<(), String> {
        match server.zip(self.gone.as_ref()) {
            Some((server, address)) => Err(server.departure(address)),
            None => Ok(()),
        }
    }

    fn robots(&mut self, start: &Url, server: Option<&Server>) -> Result<Robots, String> {
        // La personne explore son propre serveur. Son robots.txt décrit le site, sans lui en
        // fermer l’accès.
        let own = server.filter(|server| server.own());
        let refused = || failure("robots-unavailable", server.map(|s| s.origin.as_str()));
        let open = || Rules::parse(start, "");
        let found = match (self.published(start), own) {
            (Ok(found), _) => found,
            (Err(Error::Cancelled), _) => return Err(PAUSED.into()),
            (Err(Error::Locked), _) => return Err(self.refusal(start)),
            (Err(error @ (Error::Fetch | Error::Tls)), Some(server)) => {
                return Err(server.silence(error));
            }
            (Err(Error::Tls), None) => return Err(
                "Certificat HTTPS non vérifiable pour robots.txt. Vérifie la chaîne de certificats du site.".into()
            ),
            // Un fichier trop lourd ou mal encodé vient d’un serveur qui répond.
            (Err(_), _) => None,
        };
        if own.is_some() {
            // La page de départ dira si ce serveur est disponible.
            self.stop = None;
        }
        let mut robots = match found {
            Some((rules, site)) => Robots {
                rules,
                published: true,
                site: Some(site),
            },
            None if own.is_some() => Robots {
                rules: open(),
                published: false,
                site: None,
            },
            None => return Err(refused()),
        };
        // Une préproduction refuse souvent tout le site aux moteurs. Ce n’est pas le fichier en ligne.
        if server.is_some() && robots.rules.closed(start) {
            robots.published = false;
            if let Some(site) = robots.site.as_mut() {
                site["closed"] = true.into();
            }
            if own.is_some() {
                robots.rules = open();
            }
        }
        if server.is_none_or(|server| server.network != Network::Local) {
            let delay = robots.rules.delay_ms();
            if delay > 30_000 {
                return Err(refused());
            }
            self.pace.slow(delay);
        }
        Ok(robots)
    }
}

fn redirect(status: u16) -> bool {
    matches!(status, 301 | 302 | 303 | 307 | 308)
}
fn location(base: &Url, reply: &Reply) -> Option<Url> {
    let raw = reply.headers.get("location")?;
    if raw.trim().is_empty() || raw.encode_utf16().take(4097).count() > 4096 {
        return None;
    }
    let mut url = base.join(raw).ok()?;
    url.set_fragment(None);
    (matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= 4096)
        .then_some(url)
}

/// Jeu de caractères annoncé par une réponse. Rien si son nom est inconnu.
fn charset(content_type: &str) -> Option<&'static Encoding> {
    static CHARSET: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)charset\s*=\s*["']?([a-z0-9_-]+)"#).unwrap());
    match CHARSET.captures(content_type) {
        Some(label) => Encoding::for_label_no_replacement(label[1].as_bytes()),
        None => Some(UTF_8),
    }
}

fn decode<'a>(bytes: &'a [u8], content_type: &str) -> Result<Cow<'a, str>, Error> {
    let enc = charset(content_type).ok_or(Error::Body)?;
    let (text, _) = enc.decode_with_bom_removal(bytes);
    if text.len() > MAX_BODY {
        return Err(Error::Size);
    }
    Ok(text)
}

fn unzipped(reply: &Reply) -> Result<(Cow<'_, [u8]>, bool), Error> {
    let encoding = reply
        .headers
        .get("content-encoding")
        .map_or("", |s| s.trim());
    let gzip = encoding.eq_ignore_ascii_case("gzip");
    if !gzip && !encoding.is_empty() && !encoding.eq_ignore_ascii_case("identity") {
        return Err(Error::Body);
    }
    Ok(if gzip && !reply.body.is_empty() {
        (inflate(&reply.body)?.into(), true)
    } else {
        (reply.body.as_slice().into(), gzip)
    })
}

/// Réglages du serveur utiles à l’audit. La valeur des en-têtes n’est pas conservée.
fn signals(reply: &Reply, bytes: usize, gzip: bool) -> Value {
    // Durée d’une règle HSTS. max-age=0 demande au navigateur de l’oublier.
    static PATTERNS: LazyLock<[Regex; 4]> = LazyLock::new(|| {
        [
            r#"(?i)charset\s*=\s*["']?[a-z0-9_-]"#,
            r#"(?i)max-age\s*=\s*"?0*[1-9]"#,
            r"(?i)^nosniff\s*(?:,|$)",
            r"(?i)(?:^|[;,])\s*frame-ancestors\s",
        ]
        .map(|pattern| Regex::new(pattern).unwrap())
    });
    let [charset, duration, nosniff, ancestors] = &*PATTERNS;
    let value = |name: &str| reply.headers.get(name).map_or("", |s| s.trim());
    let csp = value("content-security-policy");
    let mut http = json!({
        "bytes": bytes,
        "gzip": gzip,
        "charset": charset.is_match(value("content-type")),
        "nofollow": html::header_directive(value("x-robots-tag"), "nofollow"),
        "hsts": duration.is_match(value("strict-transport-security")),
        "csp": !csp.is_empty(),
        "nosniff": nosniff.is_match(value("x-content-type-options")),
        "frame": !value("x-frame-options").is_empty() || ancestors.is_match(csp),
    });
    if let Some(ms) = reply.ms {
        http["ms"] = ms.into();
    }
    http
}

/// Statut et en-têtes utiles à l’audit, puis le texte d’un document HTML.
fn receive(page: &mut Value, url: &Url, r: &Reply) -> Result<Option<String>, Error> {
    let raw = r
        .headers
        .get("content-type")
        .map(String::as_str)
        .unwrap_or_default();
    let mime = raw
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let html = (200..300).contains(&r.status)
        && matches!(mime.as_str(), "text/html" | "application/xhtml+xml");
    let document = html.then(|| unzipped(r)).transpose()?;
    let body = match &document {
        Some((bytes, _)) => Some(decode(bytes, raw)?.into_owned()),
        None => None,
    };
    page["status"] = r.status.into();
    page["contentType"] = mime.into();
    page["noindex"] = r
        .headers
        .get("x-robots-tag")
        .is_some_and(|v| html::header_directive(v, "noindex"))
        .into();
    if let Some((bytes, gzip)) = &document {
        page["http"] = signals(r, bytes.len(), *gzip);
    }
    if redirect(r.status) {
        if let Some(target) = location(url, r) {
            page["redirect"] = target.to_string().into()
        }
    }
    Ok(body)
}

/// Contenu de la page, lu dans son HTML. Un autre document n’en a pas.
fn fill(
    page: &mut Value,
    url: &Url,
    html: Option<String>,
    reasons: &mut BTreeSet<String>,
    links: Option<&Links>,
    cleaner: &Cleaner,
) -> Result<Option<Found>, Error> {
    html.map(|html| html::extract_at(page, &html, reasons, url, links, cleaner))
        .transpose()
        .map_err(|_| Error::Body)
}

fn visit(
    job: &Job,
    robots: &Robots,
    client: &mut Transport,
    renderer: Option<&mut Renderer>,
    reasons: &mut BTreeSet<String>,
    cleaner: &Cleaner,
    first: bool,
) -> Result<(Value, Option<Found>), String> {
    let url = Url::parse(&job.url).map_err(|_| INVALID)?;
    let access = robots.evaluate(&url);
    let mut page = json!({
        "url": job.url, "depth": job.depth, "status": null,
        "title": "", "description": "", "h1": [], "canonical": "",
        "noindex": false, "contentType": "", "redirect": "", "error": "",
        "links": [], "geo": {}
    });
    page["geo"]["bots"] = access.bots;
    if robots.published {
        page["searchBlocked"] = json!(access.blocked);
    }
    if let Some(site) = robots.site.as_ref().filter(|_| first) {
        page["site"] = site.clone();
    }
    if !access.allowed {
        page["error"] = "robots".into();
        return Ok((page, None));
    }
    let links = client.links;
    let origin = links.map(|links| links.server.origin().ascii_serialization());
    let read = client
        .get(&url, Kind::Html)
        .and_then(|r| receive(&mut page, &url, &r));
    if first && page["status"] == 401 {
        return Err(client.refusal(&url));
    }
    // Vers HTTPS ou vers le site en ligne, cette redirection désigne ici la même page.
    if first && links.is_some() && page["redirect"] == job.url {
        return Err(format!(
            "{} redirige vers HTTPS ou vers le site en ligne. Indique son adresse finale.",
            origin.unwrap_or_default()
        ));
    }
    let renderer = renderer.filter(|_| page["status"] == 200);
    let scripted = renderer.is_some();
    let html = match (read, renderer) {
        (Ok(Some(html)), Some(renderer)) => {
            let rendered = renderer.render(&url, &html, robots, client)?;
            rendered.map(Some).ok_or(Error::Body)
        }
        (read, _) => read,
    };
    let found = html.and_then(|html| fill(&mut page, &url, html, reasons, links, cleaner));
    let reason = match found {
        Ok(found) => return Ok((page, found)),
        Err(Error::Cancelled) => return Err(PAUSED.into()),
        Err(_) if scripted => "render",
        Err(Error::Tls) => "tls",
        Err(Error::Size) => "size",
        Err(_) => "fetch",
    };
    if first && reason != "render" {
        return Err(failure(reason, origin.as_deref()));
    }
    page["error"] = reason.into();
    reasons.insert(reason.into());
    Ok((page, None))
}

fn connect(server: &Server, identity: Identity) -> Result<Http, String> {
    let (_, links) = served(&server.origin, server)?;
    Http::new(&links.server, server.network, identity)
}

/// program affiche les pages quand le rendu JavaScript est demandé. login porte identifiant:mot de
/// passe d’un site protégé. Une reprise, sans args, le demande aussi.
pub fn scan(
    program: &Path,
    path: &Path,
    args: Option<&Value>,
    login: Option<&str>,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
) -> Result<Value, String> {
    // Une reprise retrouve son serveur dans les réglages, sans relire la page de départ.
    let prepared = args.map(|args| {
        let find = |host: &str| lookup(host, cancelled);
        // Ce premier contact cherche l’adresse publique du serveur. Il n’a pas besoin d’un téléphone.
        let identity = Identity {
            mobile: false,
            login,
        };
        start::prepare(args, &find, |server, url| {
            let http = connect(&server, identity)?;
            let read = &mut |url: &Url, kind: Kind| http.get(url, kind, cancelled);
            start::open(server, url, login, cancelled, read)
        })
    });
    if cancelled() {
        return Err(PAUSED.into());
    }
    let prepared = prepared.transpose()?;
    launch(program, path, prepared.as_ref(), login, cancelled, progress)
}

/// Visite planifiée. Personne ne la suit, elle reste donc sur Internet. Un nom qui mène à un réseau
/// privé n’est pas pris pour un serveur de la personne.
pub fn planned(
    program: &Path,
    path: &Path,
    args: &Value,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
) -> Result<Value, String> {
    launch(program, path, Some(args), None, cancelled, progress)
}

fn launch(
    program: &Path,
    path: &Path,
    args: Option<&Value>,
    login: Option<&str>,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
) -> Result<Value, String> {
    let plan = config(Some(path), args, login)?;
    let identity = Identity {
        mobile: plan.opts.mobile,
        login: login.filter(|_| plan.opts.login),
    };
    let http = match &plan.opts.server {
        Some(server) => connect(server, identity)?,
        None => Http::new(&plan.start, Network::Public, identity)?,
    };
    run(
        JobConfig {
            plan,
            program,
            path: Some(path),
            resume: args.is_none(),
        },
        cancelled,
        progress,
        &mut |url, kind| http.get(url, kind, cancelled),
        true,
    )
}

#[cfg(any(test, feature = "simulation"))]
pub fn simulate(
    program: &Path,
    path: Option<&Path>,
    args: Option<&Value>,
    login: Option<&str>,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
    read: &mut Fetch,
) -> Result<Value, String> {
    let prepared = args.map(|args| {
        // Le banc de parité donne un serveur déjà situé. La fenêtre de test donne son adresse.
        if args[2]["server"].is_object() {
            return Ok(args.clone());
        }
        start::prepare(args, &|_| Err(Error::Fetch), |server, url| {
            start::open(server, url, login, cancelled, read)
        })
    });
    let prepared = prepared.transpose()?;
    run(
        JobConfig {
            plan: config(path, prepared.as_ref(), login)?,
            program,
            path,
            resume: args.is_none(),
        },
        cancelled,
        progress,
        read,
        false,
    )
}

struct JobConfig<'a> {
    plan: Plan,
    program: &'a Path,
    path: Option<&'a Path>,
    resume: bool,
}

fn run(
    config: JobConfig,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
    read: &mut Fetch,
    live: bool,
) -> Result<Value, String> {
    let fresh = config.path.filter(|_| !config.resume);
    let plan = &config.plan;
    let refused = refusal(&plan.start, plan.links.as_ref(), plan.opts.login);
    let result = follow(config, cancelled, progress, read, live);
    // Rien n’a été lu. La visite recommencera avec un identifiant, elle n’attend pas une reprise.
    if let Some(path) = fresh.filter(|_| result.as_ref().is_err_and(|error| *error == refused)) {
        clear(path)?;
    }
    result
}

fn follow(
    config: JobConfig,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
    read: &mut Fetch,
    live: bool,
) -> Result<Value, String> {
    if cancelled() {
        return Err(PAUSED.into());
    }
    let JobConfig {
        plan,
        program,
        path,
        resume,
    } = config;
    let Plan {
        opts,
        start,
        links,
        cleaner,
        first,
    } = plan;
    let given = first.len() - 1;
    let render = || Renderer::start(program, opts.mobile, cancelled);
    // Avant le point de reprise. Une visite neuve refusée n’en laisse pas.
    let mut renderer = (opts.javascript && !resume).then(render).transpose()?;
    let (mut db, saved) = if let Some(path) = path {
        let (db, saved) = Checkpoint::open(path, &opts, (!resume).then_some(first))?;
        (Some(db), saved)
    } else {
        (None, Restore::fresh(first))
    };
    let Restore {
        mut pages,
        jobs,
        mut reasons,
        mut bytes,
        spent,
        mut sitemap,
        started,
        finished,
    } = saved;
    let scope = opts.scope.clone().unwrap_or_default();
    let mut queue = State::restore(
        opts.seed.clone(),
        opts.limit,
        jobs,
        pages.len(),
        spent,
        opts.sitemap.is_some() && sitemap.is_none(),
    )?
    .choose(Folders::new(&scope, &start), scope.list.is_some());
    for page in &pages {
        let [url, redirect] = ["url", "redirect"].map(|key| page[key].as_str().unwrap_or_default());
        queue.arrive(url, redirect);
    }
    let mut prosed: usize = pages.iter().map(prose::size).sum();
    let server = opts.server.as_ref();
    // L’adresse vraiment demandée. Celle du site ferait croire à une visite en ligne.
    let progress = &mut |total: usize, url: &str| {
        let page = Url::parse(url)
            .ok()
            .filter(|page| page.origin() == start.origin());
        let asked = links.as_ref().zip(page);
        let asked = asked.and_then(|(links, page)| links.address(&page));
        progress(total, asked.as_ref().map_or(url, Url::as_str));
    };
    let network = server.map_or(Network::Public, |server| server.network);
    let mut client = Transport::new(read, cancelled, live, network);
    client.links = links.as_ref();
    client.login = opts.login;
    let complete = queue.next().is_none() && (opts.sitemap.is_none() || sitemap.is_some());
    if finished.is_none()
        && !complete
        && !reasons.contains("rate-limit")
        && !reasons.contains("unavailable")
    {
        // Une visite reprise peut n’avoir plus rien à lire.
        if opts.javascript && resume {
            renderer = Some(render()?);
        }
        let robots = client.robots(&start, server)?;
        let scope = sitemap::Scope {
            rules: &robots.rules,
            server: links.as_ref(),
            cleaner: &cleaner,
        };
        let mut resources = opts.resources.then(|| Resources::restore(&pages));
        let outbound = opts.external.then(|| Outbound::restore(&pages, live));
        let mut outbound = outbound.transpose()?;
        loop {
            if cancelled() {
                return Err(PAUSED.into());
            }
            if client.stop.is_some() {
                break;
            }
            let Some(job) = queue.next() else {
                let Some(raw) = opts.sitemap.as_ref().filter(|_| sitemap.is_none()) else {
                    break;
                };
                let root = Url::parse(raw).map_err(|_| INVALID)?;
                let data = sitemap::read(&root, &scope, &mut |url| client.get(url, Kind::Sitemap))?;
                client.check_presence(server)?;
                if !data["errors"].as_array().ok_or(INVALID)?.is_empty() {
                    reasons.insert("sitemap".into());
                }
                let urls = data["urls"].as_array().ok_or(INVALID)?;
                let step = queue.sitemap(urls.iter().map(|u| u.as_str().unwrap_or_default()))?;
                if step.limited {
                    reasons.insert("limit".into());
                }
                if let Some(stop) = client.stop {
                    reasons.insert(stop.into());
                }
                if let Some(db) = db.as_mut() {
                    db.commit(pages.len(), None, Some(&data), &queue, &step, &reasons)?;
                }
                sitemap = Some(data);
                continue;
            };
            let first = pages.is_empty();
            let visited = visit(
                job,
                &robots,
                &mut client,
                renderer.as_mut(),
                &mut reasons,
                &cleaner,
                first,
            );
            client.check_presence(server)?;
            let (mut page, found) = visited?;
            if let Some(found) = found {
                let visiting = &mut |url: &str| progress(pages.len(), url);
                if let Some(resources) = resources.as_mut() {
                    resources.check(&mut page, &found, &robots, &mut client, visiting)?;
                    client.check_presence(server)?;
                }
                if let Some(outbound) = outbound.as_mut() {
                    outbound.check(&mut page, &found.outbound, &start, &mut client, visiting)?;
                }
            }
            if let Some(stop) = client.stop {
                reasons.insert(stop.into());
            }
            let keep = queue.remaining();
            if page["links"].as_array().ok_or(INVALID)?.len() > keep {
                page["links"].as_array_mut().ok_or(INVALID)?.truncate(keep);
                page["linksTruncated"] = true.into();
                if let Some(Value::Array(indexes)) = page.pointer_mut("/technical/nofollowLinks") {
                    indexes.retain(|i| i.as_u64().is_some_and(|i| i < keep as u64));
                }
                reasons.insert("link-budget".into());
            }
            prosed = prose::fit(&mut page, prosed);
            let raw = page.to_string();
            // Les relevés de mots ont leur propre place. La visite va aussi loin que sans eux.
            bytes += raw.len() - prose::size(&page);
            if bytes > MAX_BYTES {
                reasons.insert("storage-budget".into());
                break;
            }
            let links = page["links"].as_array().ok_or(INVALID)?;
            let url = page["url"].as_str().ok_or(INVALID)?;
            let step = queue.page(
                url,
                links.iter().map(|s| s.as_str().unwrap_or_default()),
                page["redirect"].as_str().ok_or(INVALID)?,
            )?;
            if step.limited {
                reasons.insert("limit".into());
            }
            if let Some(db) = db.as_mut() {
                db.commit(pages.len() + 1, Some(&raw), None, &queue, &step, &reasons)?;
            }
            progress(pages.len() + 1, url);
            pages.push(page);
        }
    }
    if cancelled() {
        return Err(PAUSED.into());
    }
    let created = finished.unwrap_or_else(now);
    if let Some(db) = db {
        db.finish(&created, &reasons)?
    }
    let mut data = json!({
        "seed": opts.seed, "limit": opts.limit, "rulesVersion": VERSION,
        "javascript": opts.javascript, "truncated": !reasons.is_empty(), "reasons": reasons, "created": created
    });
    if let Some(started) = started {
        data["started"] = started.into();
    }
    if opts.mobile {
        data["mobile"] = true.into();
    }
    if opts.scope.is_some() {
        data["scope"] = json!(scope);
        // Le nombre suffit à l’audit. Les adresses y suivent déjà la page de départ.
        if scope.list.is_some() {
            data["scope"]["list"] = given.into();
        }
    }
    data["pages"] = Value::Array(pages);
    if let Some(xml) = sitemap {
        data["sitemap"] = xml
    }
    if let Some(server) = server {
        data["server"] = json!(server)
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};

    pub(super) const SEED: &str = "https://site.test/";
    fn args() -> Value {
        json!([SEED,30,{"javascript":false}])
    }
    /// Une visite sans rendu JavaScript.
    pub(super) fn simulate(
        path: Option<&Path>,
        args: Option<&Value>,
        cancelled: &dyn Fn() -> bool,
        progress: &mut dyn FnMut(usize, &str),
        read: &mut Fetch,
    ) -> Result<Value, String> {
        let program = Path::new("/absent");
        super::simulate(program, path, args, None, cancelled, progress, read)
    }
    pub(super) fn reply(status: u16, text: &str) -> Reply {
        Reply {
            status,
            body: text.as_bytes().to_vec(),
            headers: [("content-type".into(), "text/html".into())].into(),
            ..Default::default()
        }
    }
    pub(super) fn temp(task: impl FnOnce(&Path)) {
        static ID: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "sillage-crawl-{}-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_micros(),
            ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&dir).unwrap();
        task(&dir.join("pending.sqlite"));
        fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn rejects_bad_options_before_opening_a_checkpoint() {
        temp(|path| {
            for bad in [
                json!([SEED,0,{"javascript":false}]),
                json!([SEED,10001,{"javascript":false}]),
                json!([SEED,3,{"javascript":"oui"}]),
                json!([SEED, 3, {}]),
                json!([SEED,3,{"javascript":false,"sitemap":"https://else.test/map.xml"}]),
                json!([SEED,3,{"javascript":false,"resources":"oui"}]),
                json!([SEED,3,{"javascript":false,"external":"oui"}]),
                json!([SEED,3,{"javascript":false,"mobile":1}]),
                json!([SEED,3,{"javascript":false,"scope":{"only":["blog"]}}]),
                json!([SEED,3,{"javascript":false,"scope":{"autre":["/a"]}}]),
                json!(["http://169.254.169.254/",10,{"javascript":false}]),
                json!([SEED,10,{"javascript":false,"server":"http://10.0.0.5/fr"}]),
                json!([SEED,10,{"javascript":false,"server":{"origin":"http://10.0.0.5","network":"local"}}]),
            ] {
                assert!(simulate(
                    Some(path),
                    Some(&bad),
                    &|| false,
                    &mut |_, _| panic!(),
                    &mut |_, _| panic!()
                )
                .is_err());
                assert!(!path.exists());
            }
        });
    }

    fn moved(to: &str) -> Reply {
        let mut reply = reply(301, "");
        reply.headers.insert("location".into(), to.into());
        reply
    }

    fn urlset(paths: &[&str]) -> Reply {
        let entries = paths
            .iter()
            .map(|path| format!("<url><loc>https://site.test{path}</loc></url>"));
        reply(
            200,
            &format!("<urlset>{}</urlset>", entries.collect::<String>()),
        )
    }

    /// Une visite de 30 URL au plus et les chemins demandés. Une adresse inconnue répond 404.
    fn explore(
        path: Option<&Path>,
        args: Option<&Value>,
        cancelled: &dyn Fn() -> bool,
        routes: &[(&str, Reply)],
    ) -> (Result<Value, String>, Vec<String>) {
        let calls = std::cell::RefCell::new(Vec::new());
        let read = &mut |url: &Url, _: Kind| {
            let asked = url[url::Position::BeforePath..].to_owned();
            let found = routes.iter().find(|(path, _)| *path == asked);
            calls.borrow_mut().push(asked);
            Ok(found.map_or_else(|| reply(404, ""), |(_, reply)| reply.clone()))
        };
        let result = simulate(path, args, cancelled, &mut |_, _| {}, read);
        (result, calls.into_inner())
    }

    fn scoped(limit: usize, scope: Value) -> Value {
        json!([SEED, limit, {"javascript": false, "scope": scope}])
    }

    fn paths(crawl: &Value) -> Vec<&str> {
        let pages = crawl["pages"].as_array().unwrap().iter();
        pages
            .map(|page| &page["url"].as_str().unwrap()[SEED.len() - 1..])
            .collect()
    }

    #[test]
    fn a_list_is_read_with_its_redirects_and_no_link() {
        let routes = [
            ("/", reply(200, "<a href='/lien'></a>")),
            ("/a", reply(200, "<a href='/b'></a><a href='/lien'></a>")),
            ("/b", moved("/c")),
            ("/c", reply(200, "<a href='/lien'></a>")),
            ("/plan.xml", urlset(&["/a", "/oubli"])),
        ];
        let mut args = scoped(30, json!({"list": ["/a", "/b", "/", "/a"]}));
        args[2]["sitemap"] = json!("https://site.test/plan.xml");
        let (crawl, calls) = explore(None, Some(&args), &|| false, &routes);
        let crawl = crawl.unwrap();
        assert_eq!(calls, ["/robots.txt", "/", "/a", "/b", "/c", "/plan.xml"]);
        let depths: Vec<_> = (0..4).map(|i| crawl["pages"][i]["depth"].clone()).collect();
        assert_eq!(depths, [0, 0, 0, 1]);
        assert_eq!(crawl["scope"], json!({"list": 2}));
        assert_eq!(crawl["sitemap"]["urls"].as_array().unwrap().len(), 2);
        assert_eq!(crawl["truncated"], false);
        let args = scoped(2, json!({"list": ["/a", "/b"]}));
        let (refused, calls) = explore(None, Some(&args), &|| false, &routes);
        let message =
            "La liste demande 3 URL avec la page de départ. Augmente la limite, fixée à 2.";
        assert_eq!((refused.unwrap_err().as_str(), calls.len()), (message, 0));
    }

    #[test]
    fn a_visit_stays_in_its_folders_whatever_leads_out_of_them() {
        let routes = [
            ("/", moved("/fr/")),
            (
                "/fr/",
                reply(200, "<a href='/blog/a'></a><a href='/contact'></a>"),
            ),
            (
                "/blog/a",
                reply(
                    200,
                    "<a href='/blog/b'></a><a href='/blog/prive'></a><a href='/blog/sortie'></a>",
                ),
            ),
            ("/blog/b", reply(200, "<a href='/fr/'></a>")),
            ("/blog/sortie", moved("/contact")),
            ("/plan.xml", urlset(&["/contact", "/blog/c"])),
        ];
        let scope = json!({"only": ["/blog/"], "exclude": ["/blog/prive"]});
        let mut args = scoped(6, scope.clone());
        args[2]["sitemap"] = json!("https://site.test/plan.xml");
        let (crawl, calls) = explore(None, Some(&args), &|| false, &routes);
        let crawl = crawl.unwrap();
        let expected = [
            "/robots.txt",
            "/",
            "/fr/",
            "/blog/a",
            "/blog/b",
            "/blog/sortie",
            "/plan.xml",
            "/blog/c",
        ];
        assert_eq!(calls, expected);
        // Une adresse écartée ne prend pas de place dans la limite.
        assert_eq!(crawl["reasons"], json!([]));
        assert_eq!(crawl["scope"], scope);
        // Un départ écarté reste lu. Ses redirections ne mènent pas dans un dossier exclu.
        let args = scoped(30, json!({"exclude": ["/fr/", "/$"]}));
        let (closed, _) = explore(None, Some(&args), &|| false, &routes);
        assert_eq!(paths(&closed.unwrap()), ["/"]);
    }

    #[test]
    fn ignored_parameters_leave_one_address_for_each_page() {
        let html = "<a href='/a?utm_source=x'></a><a href='/a'></a><a href='/a?p=2&utm_medium=y'></a><a href='/go'></a>";
        let routes = [
            ("/", reply(200, html)),
            ("/a", reply(200, "")),
            ("/a?p=2", reply(200, "")),
            ("/go", moved("/a?utm_source=go")),
            ("/a?utm_source=go", reply(200, "")),
            ("/plan.xml", urlset(&["/a?utm_campaign=z"])),
        ];
        let mut args = scoped(30, json!({"ignore": ["utm_*"]}));
        args[0] = json!(format!("{SEED}?utm_source=mail"));
        args[2]["sitemap"] = json!("https://site.test/plan.xml");
        let (crawl, _) = explore(None, Some(&args), &|| false, &routes);
        let crawl = crawl.unwrap();
        // Le site choisit lui-même la destination de ses redirections.
        let expected = ["/", "/a", "/a?p=2", "/go", "/a?utm_source=go"];
        assert_eq!(
            (crawl["seed"].as_str(), paths(&crawl)),
            (Some(SEED), expected.into())
        );
        assert_eq!(crawl["sitemap"]["urls"], json!([format!("{SEED}a")]));
    }

    #[test]
    fn a_paused_list_resumes_with_its_remaining_addresses() {
        temp(|path| {
            let routes = ["/", "/a", "/b"].map(|path| (path, reply(200, "")));
            let scope = json!({"list": ["/a", "/b"], "ignore": ["x"]});
            let mut args = scoped(10, scope.clone());
            args[2]["mobile"] = json!(true);
            let stop = || path.exists() && pending(path).unwrap()["total"] == 1;
            let (paused, calls) = explore(Some(path), Some(&args), &stop, &routes);
            assert_eq!(paused.unwrap_err(), PAUSED);
            assert_eq!(calls, ["/robots.txt", "/"]);
            let saved = pending(path).unwrap();
            assert_eq!((&saved["scope"], &saved["mobile"]), (&scope, &json!(true)));
            let (crawl, calls) = explore(Some(path), None, &|| false, &routes);
            let crawl = crawl.unwrap();
            assert_eq!(calls, ["/robots.txt", "/a", "/b"]);
            assert_eq!(crawl["scope"], json!({"list": 2, "ignore": ["x"]}));
            assert_eq!(crawl["mobile"], true);
        });
    }

    #[test]
    fn a_login_is_required_again_to_resume_and_never_written() {
        const LOGIN: &str = "été:mot de:passe";
        temp(|path| {
            let run = |args: Option<&Value>, login: Option<&str>, stop: &dyn Fn() -> bool| {
                let read = &mut |url: &Url, _: Kind| {
                    Ok(match url.path() {
                        "/robots.txt" => reply(404, ""),
                        "/" => reply(200, "<a href='/a'></a>"),
                        _ => reply(200, ""),
                    })
                };
                let program = Path::new("/absent");
                super::simulate(program, Some(path), args, login, stop, &mut |_, _| {}, read)
            };
            let half = || path.exists() && pending(path).unwrap()["total"] == 1;
            let paused = run(Some(&args()), Some(LOGIN), &half);
            assert_eq!(paused.unwrap_err(), PAUSED);
            assert_eq!(pending(path).unwrap()["login"], true);
            let folder = path.parent().unwrap();
            for file in fs::read_dir(folder).unwrap() {
                let bytes = fs::read(file.unwrap().path()).unwrap();
                let text = String::from_utf8_lossy(&bytes);
                assert!(!text.contains("passe") && !text.contains("été"));
            }
            let needed = "Ce crawl a besoin de l’identifiant et du mot de passe du site.";
            assert_eq!(run(None, None, &|| false).unwrap_err(), needed);
            // Un autre mot de passe à la reprise laisse les pages déjà lues.
            let closed = &mut |_: &Url, _: Kind| Ok(reply(401, ""));
            let (program, silent) = (Path::new("/absent"), &mut |_: usize, _: &str| {});
            let other = Some("a:b");
            let refused =
                super::simulate(program, Some(path), None, other, &|| false, silent, closed);
            let refused = refused.unwrap_err();
            assert!(refused.contains("refuse cet identifiant"), "{refused}");
            assert_eq!(pending(path).unwrap()["total"], 1);
            let crawl = run(None, Some(LOGIN), &|| false).unwrap();
            assert_eq!(paths(&crawl), ["/", "/a"]);
            assert!(!crawl.to_string().contains("passe"));
        });
        let visit = |seed: &str, login: Option<&str>, robots: u16| {
            let args = json!([seed, 10, {"javascript": false}]);
            let read = &mut |url: &Url, _: Kind| {
                let status = if url.path() == "/robots.txt" {
                    robots
                } else {
                    401
                };
                Ok(reply(status, ""))
            };
            let program = Path::new("/absent");
            let mut result = Ok(Value::Null);
            temp(|path| {
                let progress = &mut |_: usize, _: &str| {};
                let args = Some(&args);
                result =
                    super::simulate(program, Some(path), args, login, &|| false, progress, read);
                // Un crawl en pause empêcherait de recommencer avec le bon mot de passe.
                assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 0);
            });
            result
        };
        // Un mot de passe ne part jamais en clair sur Internet.
        for (seed, login, robots, message) in [
            ("http://site.test/", Some("a:b"), 401, "n’est pas en HTTPS"),
            (SEED, Some("a:b"), 401, "refuse cet identifiant"),
            (SEED, None, 401, "https://site.test demande un mot de passe"),
            // robots.txt ouvert, page de départ fermée. Aucun audit d’une seule page 401.
            (SEED, None, 200, "https://site.test demande un mot de passe"),
            (SEED, Some("a"), 200, "un identifiant et un mot de passe"),
            (
                SEED,
                Some("a:b\r\nX: y"),
                200,
                "un identifiant et un mot de passe",
            ),
        ] {
            let error = visit(seed, login, robots).unwrap_err();
            assert!(error.contains(message), "{error}");
        }
        // Une autre page fermée reste un constat ordinaire.
        let routes = [
            ("/", reply(200, "<a href='/compte'></a>")),
            ("/compte", reply(401, "")),
        ];
        let (crawl, _) = explore(None, Some(&args()), &|| false, &routes);
        assert_eq!(crawl.unwrap()["pages"][1]["status"], 401);
    }

    #[test]
    fn status_stops_all_work_including_sitemap_after_resume() {
        for (code, reason) in [(429, "rate-limit"), (503, "unavailable")] {
            temp(|path| {
                let mut opt = args();
                opt[2]["sitemap"] = json!("https://site.test/map.xml");
                let stop = Cell::new(false);
                let read = &mut |url: &Url, _: Kind| {
                    Ok(match url.path() {
                        "/robots.txt" => reply(404, ""),
                        "/" => reply(200, "<a href='/busy'></a><a href='/later'></a>"),
                        "/busy" => reply(code, ""),
                        _ => panic!("request after throttling"),
                    })
                };
                let result = simulate(
                    Some(path),
                    Some(&opt),
                    &|| stop.get(),
                    &mut |n, _| stop.set(n == 2),
                    read,
                );
                assert_eq!(result.unwrap_err(), PAUSED);
                assert_eq!(pending(path).unwrap()["total"], 2);
                let snapshot = simulate(
                    Some(path),
                    None,
                    &|| false,
                    &mut |_, _| panic!(),
                    &mut |_, _| panic!(),
                )
                .unwrap();
                assert_eq!(snapshot["pages"][1]["status"], code);
                assert_eq!(snapshot["reasons"], json!([reason]));
                assert_eq!(snapshot["truncated"], true);
            });
        }
    }

    fn zip(text: &str) -> Vec<u8> {
        use std::io::Write;
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(text.as_bytes()).unwrap();
        gz.finish().unwrap()
    }

    #[test]
    fn measures_the_decompressed_response_and_summarizes_its_protections() {
        let markup = "<title>Été</title><a href='/nue'></a><a href='/pdf'></a>";
        let headers = [
            ("content-type", "text/html; charset=utf-8"),
            ("content-encoding", "gzip"),
            ("x-robots-tag", "nofollow"),
            (
                "strict-transport-security",
                "max-age=31536000; includeSubDomains",
            ),
            (
                "content-security-policy",
                "default-src 'self'; frame-ancestors 'none'",
            ),
            ("x-content-type-options", "nosniff"),
        ];
        let robots =
            "User-agent: Googlebot\nDisallow: /nue\nUser-agent: Bingbot\nDisallow: /\nrègle";
        let data = simulate(
            None,
            Some(&args()),
            &|| false,
            &mut |_, _| {},
            &mut |url, _| {
                Ok(match url.path() {
                    "/robots.txt" => reply(200, robots),
                    "/" => Reply {
                        status: 200,
                        headers: headers.map(|(k, v)| (k.into(), v.into())).into(),
                        body: zip(markup),
                        ms: Some(42),
                    },
                    "/nue" => {
                        let mut bare = reply(200, "é");
                        let hsts = ("strict-transport-security".into(), "max-age=0".into());
                        bare.headers.extend([hsts]);
                        bare
                    }
                    _ => {
                        let mut pdf = reply(200, "%PDF");
                        let kind = ("content-type".into(), "application/pdf".into());
                        pdf.headers.extend([kind]);
                        pdf
                    }
                })
            },
        )
        .unwrap();
        let [home, bare, pdf] = data["pages"].as_array().unwrap().as_slice() else {
            panic!("three pages expected");
        };
        assert_eq!(home["title"], "Été");
        assert_eq!(
            home["http"],
            json!({"ms": 42, "bytes": markup.len(), "gzip": true, "charset": true, "nofollow": true,
                "hsts": true, "csp": true, "nosniff": true, "frame": true})
        );
        assert_eq!(
            home["site"],
            json!({"robots": 200, "invalid": 1, "sitemaps": 0})
        );
        assert_eq!(home["searchBlocked"], json!(["Bingbot"]));
        assert_eq!(
            bare["http"],
            json!({"bytes": 2, "gzip": false, "charset": false, "nofollow": false,
                "hsts": false, "csp": false, "nosniff": false, "frame": false})
        );
        assert_eq!(bare["searchBlocked"], json!(["Googlebot", "Bingbot"]));
        assert!(bare.get("site").is_none() && pdf.get("http").is_none());
    }

    #[test]
    fn separates_an_oversized_page_from_an_unreachable_one() {
        let large = " ".repeat(MAX_BODY + 1);
        for (body, reason) in [
            (large.clone().into_bytes(), "size"),
            (zip(&large), "size"),
            (zip("<p>Coupé</p>")[..20].to_vec(), "fetch"),
            (b"<p>Pas du gzip</p>".to_vec(), "fetch"),
        ] {
            let read = &mut |url: &Url, _: Kind| {
                Ok(match url.path() {
                    "/robots.txt" => reply(404, ""),
                    "/" => reply(200, "<a href='/lourde'></a>"),
                    _ => {
                        let mut page = reply(200, "");
                        page.body = body.clone();
                        if page.body.len() < large.len() {
                            page.headers
                                .insert("content-encoding".into(), "gzip".into());
                        }
                        page
                    }
                })
            };
            let data = simulate(None, Some(&args()), &|| false, &mut |_, _| {}, read).unwrap();
            assert_eq!(data["reasons"], json!([reason]));
            assert_eq!(data["pages"][1]["error"], reason);
            assert_eq!(data["pages"][1]["status"], Value::Null);
        }
        let first = simulate(
            None,
            Some(&args()),
            &|| false,
            &mut |_, _| {},
            &mut |url, _| {
                Ok(if url.path() == "/" {
                    reply(200, &large)
                } else {
                    reply(404, "")
                })
            },
        );
        assert!(first.unwrap_err().contains("2 Mio"));
    }

    #[test]
    fn the_link_budget_also_shortens_nofollow_positions() {
        let links: String = (0..1000)
            .map(|i| format!("<a href='/p{i}' rel=nofollow></a>"))
            .collect();
        let limited = json!([SEED, 12, {"javascript": false}]);
        let data = simulate(
            None,
            Some(&limited),
            &|| false,
            &mut |_, _| {},
            &mut |url, _| {
                Ok(if url.path() == "/robots.txt" {
                    reply(404, "")
                } else {
                    reply(200, &links)
                })
            },
        )
        .unwrap();
        let pages = data["pages"].as_array().unwrap();
        let counts: Vec<_> = pages
            .iter()
            .map(|p| {
                let count = |v: &Value| v.as_array().unwrap().len();
                (count(&p["links"]), count(&p["technical"]["nofollowLinks"]))
            })
            .collect();
        assert_eq!(counts[9], (1000, 1000));
        assert_eq!(counts[10], (0, 0));
    }

    /// Réponses du petit site commun aux deux moteurs.
    fn shared(site: &Value, url: &Url) -> Result<Reply, Error> {
        let key = &url.path()[1..];
        let html = json!({"content-type": "text/html"});
        let (status, body, headers) = if key == "robots.txt" {
            (200, &site["robots"], &Value::Null)
        } else if let Some(body) = site["pages"].get(key) {
            (200, body, &html)
        } else {
            let file = site["files"].get(key).ok_or(Error::Fetch)?;
            let status = file["status"].as_u64().unwrap() as u16;
            (status, &Value::Null, &file["headers"])
        };
        Ok(Reply {
            status,
            body: body.as_str().unwrap_or_default().into(),
            headers: headers
                .as_object()
                .into_iter()
                .flatten()
                .map(|(k, v)| (k.clone(), v.as_str().unwrap().into()))
                .collect(),
            ms: None,
        })
    }

    #[test]
    fn each_file_is_requested_once_and_survives_a_pause() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/technical.json")).unwrap();
        let site = &fixture["resources"];
        let check = |data: &Value, calls: &[String], expected: &[Value]| {
            assert_eq!(json!(calls), json!(expected));
            for (page, resources) in data["pages"]
                .as_array()
                .unwrap()
                .iter()
                .zip(site["expected"].as_array().unwrap())
            {
                assert_eq!(&page["resources"], resources);
                let links = page["links"].as_array().unwrap().len();
                assert!(html::technical::valid(page, links));
            }
            assert_eq!(data["pages"].as_array().unwrap().len(), 3);
            assert_eq!(data["truncated"], false);
        };
        let expected = site["calls"].as_array().unwrap();
        let start = json!(["https://exemple.test/", 20, {"javascript": false, "resources": true}]);
        temp(|path| {
            let stop = Cell::new(false);
            let mut calls = Vec::new();
            let mut seen = Vec::new();
            let paused = simulate(
                Some(path),
                Some(&start),
                &|| stop.get(),
                &mut |n, url| seen.push((n, url.to_owned())),
                &mut |url, _| {
                    calls.push(url.path()[1..].to_owned());
                    stop.set(url.path() == "/logo.png");
                    if stop.get() {
                        return Err(Error::Cancelled);
                    }
                    shared(site, url)
                },
            );
            assert_eq!(paused.unwrap_err(), PAUSED);
            // La visite d’un fichier garde le nombre de pages terminées.
            assert_eq!(seen[0], (0, "https://exemple.test/site.css".into()));
            assert_eq!(seen[6], (1, "https://exemple.test/".into()));
            assert_eq!(pending(path).unwrap()["resources"], true);
            assert_eq!(pending(path).unwrap()["total"], 1);
            calls.clear();
            let data = simulate(
                Some(path),
                None,
                &|| false,
                &mut |_, _| {},
                &mut |url, _| {
                    calls.push(url.path()[1..].to_owned());
                    shared(site, url)
                },
            )
            .unwrap();
            let second = expected.iter().position(|call| call == "deux").unwrap();
            check(
                &data,
                &calls,
                &[&expected[..1], &expected[second..]].concat(),
            );
        });
        let mut calls = Vec::new();
        let read = &mut |url: &Url, _: Kind| {
            calls.push(url.path()[1..].to_owned());
            shared(site, url)
        };
        let data = simulate(None, Some(&start), &|| false, &mut |_, _| {}, read).unwrap();
        check(&data, &calls, expected);
        let plain = json!(["https://exemple.test/", 20, {"javascript": false}]);
        let read = &mut |url: &Url, _: Kind| shared(site, url);
        let data = simulate(None, Some(&plain), &|| false, &mut |_, _| {}, read).unwrap();
        assert!(data["pages"][0].get("resources").is_none());
    }

    #[test]
    fn a_broken_file_does_not_stop_the_visit_and_a_counted_remainder_is_kept() {
        let images = |range: std::ops::Range<usize>| -> String {
            range.map(|i| format!("<img src='/{i}.png'>")).collect()
        };
        let option = json!([SEED, 20, {"javascript": false, "resources": true}]);
        let all = [(498, 0), (10, 5), (1, 1)];
        let three = [(3, 495), (0, 15), (1, 1)];
        let cases: [(fn(usize) -> u16, usize, _); 4] = [
            (|_| 204, 500, all),
            (|n| if n % 3 == 0 { 204 } else { 503 }, 500, all),
            (|_| 503, 3, three),
            (|n| if n == 3 { 429 } else { 204 }, 3, three),
        ];
        for (status, requested, counts) in cases {
            let mut files = 0;
            let read = &mut |url: &Url, kind: Kind| {
                if kind == Kind::File {
                    files += 1;
                    return Ok(reply(status(files), ""));
                }
                Ok(match url.path() {
                    "/" => {
                        let links = "<a href='/suite'></a><a href='/fin'></a>";
                        reply(200, &(images(0..498) + links))
                    }
                    "/suite" => reply(200, &images(490..505)),
                    "/fin" => reply(200, &(images(0..1) + &images(600..601))),
                    _ => reply(404, ""),
                })
            };
            let data = simulate(None, Some(&option), &|| false, &mut |_, _| {}, read).unwrap();
            // Les pages sont toutes lues. La visite reste complète.
            assert_eq!(data["reasons"], json!([]));
            let found: Vec<_> = data["pages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|page| {
                    let resources = &page["resources"];
                    let used = resources["used"].as_array().unwrap().len();
                    (used, resources["unchecked"].as_u64().unwrap())
                })
                .collect();
            assert_eq!(found, counts);
            assert_eq!(files, requested);
        }
        // Un fichier interdit ou sans réponse n’interrompt pas une suite de refus.
        let mut files = 0;
        let read = &mut |url: &Url, kind: Kind| {
            if kind == Kind::File {
                files += 1;
                return if files % 2 == 1 {
                    Ok(reply(503, ""))
                } else {
                    Err(Error::Fetch)
                };
            }
            Ok(match url.path() {
                "/" => reply(200, &images(0..498)),
                "/robots.txt" => reply(200, "User-agent: *\nDisallow: /3.png"),
                _ => reply(404, ""),
            })
        };
        let data = simulate(None, Some(&option), &|| false, &mut |_, _| {}, read).unwrap();
        let resources = &data["pages"][0]["resources"];
        assert_eq!(resources["used"].as_array().unwrap().len(), 6);
        assert_eq!(resources["unchecked"], 492);
        assert_eq!(files, 5);
    }

    #[test]
    fn retries_the_first_page_and_never_replaces_a_paused_job() {
        temp(|path| {
            let fail = &mut |_: &Url, kind: Kind| {
                if kind == Kind::Resource {
                    Ok(reply(410, ""))
                } else {
                    Err(Error::Tls)
                }
            };
            let err = simulate(
                Some(path),
                Some(&args()),
                &|| false,
                &mut |_, _| panic!(),
                fail,
            )
            .unwrap_err();
            assert!(err.contains("HTTPS"));
            assert_eq!(pending(path).unwrap()["total"], 0);
            assert!(simulate(
                Some(path),
                Some(&args()),
                &|| false,
                &mut |_, _| panic!(),
                &mut |_, _| panic!()
            )
            .is_err());
            let saved = simulate(Some(path), None, &|| false, &mut |_, _| {}, &mut |_, _| {
                Ok(reply(200, ""))
            })
            .unwrap();
            assert_eq!(saved["pages"][0]["status"], 200);
            // Recover from a crash between the last commit and history insertion.
            let restored = simulate(
                Some(path),
                None,
                &|| false,
                &mut |_, _| panic!(),
                &mut |_, _| panic!(),
            )
            .unwrap();
            assert_eq!(saved, restored);
        });
    }

    #[test]
    fn a_status_outside_the_standard_range_is_kept_and_archived() {
        let option = json!([SEED, 20, {"javascript": false, "resources": true}]);
        let read = &mut |url: &Url, _: Kind| {
            Ok(match url.path() {
                "/" => reply(200, "<script src='/a.js'></script><a href='/mur'></a>"),
                "/robots.txt" => reply(404, ""),
                _ => reply(999, ""),
            })
        };
        let data = simulate(None, Some(&option), &|| false, &mut |_, _| {}, read).unwrap();
        assert_eq!(data["pages"][0]["resources"]["checked"][0]["status"], 999);
        assert_eq!(data["pages"][1]["status"], 999);
        temp(|path| assert_eq!(crate::history::archive(path, &data).unwrap(), 1));
    }

    #[test]
    fn a_checkpoint_survives_without_its_wal_files() {
        temp(|path| {
            let stop = Cell::new(false);
            let read = &mut |_: &Url, _: Kind| Ok(reply(200, "<a href='/second'>x</a>"));
            let paused = simulate(
                Some(path),
                Some(&args()),
                &|| stop.get(),
                &mut |_, _| stop.set(true),
                read,
            );
            assert_eq!(paused.unwrap_err(), PAUSED);
            let saved = pending(path).unwrap();
            assert_eq!(saved["total"], 1);
            // Node les supprime en fermant la base, le SQLite d’Apple les garde.
            for suffix in ["-wal", "-shm"] {
                fs::remove_file(path.with_file_name(format!("pending.sqlite{suffix}"))).unwrap();
            }
            assert_eq!(pending(path).unwrap(), saved);
            let done = simulate(Some(path), None, &|| false, &mut |_, _| {}, read).unwrap();
            assert_eq!(done["pages"].as_array().unwrap().len(), 2);
        });
    }

    #[test]
    fn a_resumed_visit_keeps_its_first_start_without_inventing_one() {
        for known in [true, false] {
            temp(|path| {
                let stop = Cell::new(false);
                let read = &mut |_: &Url, _: Kind| Ok(reply(200, "<a href='/second'>x</a>"));
                let pause = &mut |_: usize, _: &str| stop.set(true);
                let paused = simulate(Some(path), Some(&args()), &|| stop.get(), pause, read);
                assert_eq!(paused.unwrap_err(), PAUSED);
                let db = rusqlite::Connection::open(path).unwrap();
                let started: String = db
                    .query_row("SELECT started FROM session", [], |row| row.get(0))
                    .unwrap();
                // Une version plus ancienne n’a pas cette colonne.
                if !known {
                    db.execute_batch("ALTER TABLE session DROP COLUMN started")
                        .unwrap();
                }
                drop(db);
                std::thread::sleep(std::time::Duration::from_millis(5));
                let mut resume =
                    || simulate(Some(path), None, &|| false, &mut |_, _| {}, read).unwrap();
                let data = resume();
                let expected = known.then(|| json!(started));
                assert_eq!(data.get("started"), expected.as_ref());
                assert!(data["created"].as_str().unwrap() > started.as_str());
                assert_eq!(resume(), data);
            });
        }
    }

    #[test]
    fn a_checkpoint_from_another_version_can_only_be_deleted() {
        temp(|path| {
            let stop = Cell::new(false);
            let paused = simulate(
                Some(path),
                Some(&args()),
                &|| stop.get(),
                &mut |_, _| stop.set(true),
                &mut |_, _| Ok(reply(200, "<a href='/second'>x</a>")),
            );
            assert_eq!(paused.unwrap_err(), PAUSED);
            assert!(pending(path).unwrap().get("outdated").is_none());
            let db = rusqlite::Connection::open(path).unwrap();
            db.execute("UPDATE session SET version='0.4'", []).unwrap();
            drop(db);
            let saved = pending(path).unwrap();
            assert_eq!(saved["outdated"], true);
            assert_eq!((&saved["seed"], &saved["total"]), (&json!(SEED), &json!(1)));
            let error = simulate(
                Some(path),
                None,
                &|| false,
                &mut |_, _| panic!(),
                &mut |_, _| panic!(),
            );
            assert!(error.unwrap_err().contains("Supprime-le"));
        });
    }

    #[test]
    fn rejects_a_tampered_checkpoint_before_network_io() {
        temp(|path| {
            let stop = Cell::new(false);
            let result = simulate(
                Some(path),
                Some(&args()),
                &|| stop.get(),
                &mut |_, _| stop.set(true),
                &mut |_, _| Ok(reply(200, "<a href='/second'>x</a>")),
            );
            assert_eq!(result.unwrap_err(), PAUSED);
            let db = rusqlite::Connection::open(path).unwrap();
            db.execute("UPDATE queue SET url='https://other.test/' WHERE id=2", [])
                .unwrap();
            drop(db);
            assert!(simulate(
                Some(path),
                None,
                &|| false,
                &mut |_, _| panic!(),
                &mut |_, _| panic!()
            )
            .is_err());
        });
    }

    #[test]
    fn rejects_inaccessible_robots_and_unreasonable_delays() {
        for first in [
            reply(200, "User-agent: *\nCrawl-delay: 31"),
            reply(403, ""),
            Reply {
                status: 302,
                headers: [("location".into(), "https://other.test/r".into())].into(),
                ..Default::default()
            },
        ] {
            let result = simulate(
                None,
                Some(&args()),
                &|| false,
                &mut |_, _| panic!(),
                &mut |url, _| {
                    assert_eq!(url.path(), "/robots.txt");
                    Ok(first.clone())
                },
            );
            assert_eq!(result.unwrap_err(), failure("robots-unavailable", None));
        }
    }

    #[test]
    fn only_a_script_of_the_person_s_own_server_may_exceed_the_page_limit() {
        let start = Url::parse(SEED).unwrap();
        for (network, accepted) in [
            (Network::Public, false),
            (Network::Private, true),
            (Network::Local, true),
        ] {
            let mut read = |_: &Url, _: Kind| Ok(reply(200, &" ".repeat(MAX_BODY + 1)));
            let mut client = Transport::new(&mut read, &|| false, false, network);
            assert_eq!(client.get(&start, Kind::Script(&[])).is_ok(), accepted);
            assert_eq!(client.get(&start, Kind::Html).unwrap_err(), Error::Size);
        }
    }

    #[test]
    fn applies_robots_delay_and_can_cancel_during_wait() {
        let start = Url::parse(SEED).unwrap();
        let calls = Cell::new(0);
        let mut read = |_: &Url, _: Kind| {
            calls.set(calls.get() + 1);
            Ok(reply(200, "User-agent: *\nCrawl-delay: 2"))
        };
        let cancel = Cell::new(false);
        let stop = || cancel.get();
        let mut client = Transport::new(&mut read, &stop, true, Network::Public);
        let robots = client.robots(&start, None).unwrap();
        assert_eq!(robots.site.unwrap()["robots"], 200);
        assert_eq!(client.pace.delay, Duration::from_secs(2));
        cancel.set(true);
        assert_eq!(
            client.get(&start, Kind::Html).unwrap_err(),
            Error::Cancelled
        );
        assert_eq!(calls.get(), 1);
    }
}
