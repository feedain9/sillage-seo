//! Single-origin HTTP transport. The crawler owns robots, pacing and redirects.
//! Une visite reste sur le réseau de son départ, même si un nom change de réponse DNS.
use crate::html::TABLES;
use flate2::bufread::GzDecoder;
use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    header::{HeaderMap, ACCEPT_ENCODING},
    Client, ClientBuilder, Response,
};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::error::Error as _;
use std::future::Future;
use std::io::{self, Read};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tokio::runtime::{Builder, Runtime};
use url::{Host, Origin, Url};

const DEADLINE: Duration = Duration::from_secs(12);
// La première compilation d’une page peut être longue.
const LOCAL_DEADLINE: Duration = Duration::from_secs(60);
/// Attente d’un serveur qui redémarre, et pause entre deux vérifications.
const RESTART: Duration = Duration::from_secs(15);
/// Avant sa première réponse, il démarre peut-être. Une adresse fausse doit quand même se voir vite.
const START: Duration = Duration::from_secs(5);
const RETRY_PAUSE: Duration = Duration::from_millis(300);
const MAX_TRIES: usize = 3;
pub(crate) const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_URL: usize = 4096;
pub(crate) const INVALID: &str = "Une URL HTTP ou HTTPS sans identifiants est requise.";
const PRIVATE: &str = "Seules les adresses publiques sont autorisées.";
const AGENT: &str = "SillageBot/0.5";
/// Celui d’un téléphone, comme le robot mobile de Google. Il annonce aussi Sillage.
pub(crate) static MOBILE_AGENT: LazyLock<String> =
    LazyLock::new(|| format!("{} (compatible; {AGENT})", TABLES.mobile_agent));
/// Textes de macOS pour un nom qui n’existe pas. std ne donne pas le code de l’erreur.
const UNKNOWN_NAME: [&str; 2] = [
    "nodename nor servname provided",
    "No address associated with nodename",
];
const KEPT: [&str; 7] = [
    "content-type",
    "location",
    "x-robots-tag",
    "strict-transport-security",
    "content-security-policy",
    "x-content-type-options",
    "x-frame-options",
];

const KEPT_FOR_FILES: [&str; 7] = [
    "content-type",
    "location",
    "content-encoding",
    "content-length",
    "cache-control",
    "expires",
    "date",
];

/// Cet ordinateur, un réseau privé ou Internet.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Network {
    Local,
    Private,
    Public,
}

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Kind<'a> {
    Html,
    Resource,
    /// Script ou données demandés par une page pendant son rendu, avec ses en-têtes.
    Script(&'a [(String, String)]),
    Sitemap,
    /// Image, feuille de style ou script. Seuls les en-têtes sont lus.
    File,
    /// Lien vers un autre site. Seuls son statut et sa redirection sont lus.
    Link,
}

impl Kind<'_> {
    /// La même demande, sans les en-têtes de la page.
    fn bare(self) -> Kind<'static> {
        match self {
            Kind::Html => Kind::Html,
            Kind::Resource => Kind::Resource,
            Kind::Script(_) => Kind::Script(&[]),
            Kind::Sitemap => Kind::Sitemap,
            Kind::File => Kind::File,
            Kind::Link => Kind::Link,
        }
    }
}

/// En développement, un module garde souvent sa carte source. react-dom dépasse alors 3 Mio.
pub(crate) fn size_limit(kind: Kind, network: Network) -> usize {
    match kind {
        Kind::Script(_) if network != Network::Public => 16 * 1024 * 1024,
        _ => MAX_BYTES,
    }
}

#[derive(Default, Clone, Debug)]
pub struct Reply {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
    /// Attente des en-têtes en millisecondes. Une simulation n’en déclare aucune.
    pub ms: Option<u64>,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    Fetch,
    /// Nom introuvable. Le site n’existe plus, ou ce Mac est hors ligne.
    Dns,
    Tls,
    Body,
    /// Plafond de lecture atteint. Le document existe, mais sa fin reste inconnue.
    Size,
    Cancelled,
    /// Le serveur de la personne a répondu, puis a disparu.
    Gone,
    /// Le site demande un mot de passe.
    Locked,
}

/// Échec d’un seul essai.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum Failure {
    /// Connexion refusée ou coupée, ou nom introuvable. Derrière Docker, un serveur arrêté accepte
    /// la connexion, puis la coupe.
    Silent(Error),
    Final(Error),
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Final(error)
    }
}

/// Décompresser une couche gzip. Le plafond porte sur la sortie de tous ses membres réunis,
/// donc une petite archive ne peut pas remplir la mémoire. Comme dans Node, des octets nuls
/// peuvent suivre l’archive.
pub(crate) fn inflate(mut bytes: &[u8]) -> Result<Vec<u8>, Error> {
    let mut body = Vec::new();
    loop {
        let mut member = GzDecoder::new(bytes);
        let left = (MAX_BYTES + 1 - body.len()) as u64;
        member
            .by_ref()
            .take(left)
            .read_to_end(&mut body)
            .map_err(|_| Error::Body)?;
        if body.len() > MAX_BYTES {
            return Err(Error::Size);
        }
        bytes = member.into_inner();
        if bytes.first().is_none_or(|byte| *byte == 0) {
            return Ok(body);
        }
    }
}

// Match the special ranges excluded by ipaddr.js in src/address.ts.
// Keep the original address family: an IPv4-mapped IPv6 address is never eligible.
fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => !matches!(
            ip.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 168, ..]
                | [192, 0, 0 | 2, _]
                | [192, 31, 196, _]
                | [192, 52, 193, _]
                | [192, 88, 99, _]
                | [192, 175, 48, _]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
        ),
        IpAddr::V6(ip) => {
            let parts = ip.segments();
            // Only 2000::/3, excluding protocol assignments, documentation, 6to4 and AS112.
            (0x2000..=0x3fff).contains(&parts[0])
                && !matches!(
                    parts,
                    [0x2001, 0..=0x1ff | 0xdb8, ..]
                        | [0x2002, ..]
                        | [0x2620, 0x4f, 0x8000, ..]
                        | [0x3fff, 0..=0xfff, ..]
                )
        }
    }
}

/// None pour une adresse qui n’est jamais contactée, comme 169.254.169.254.
pub(crate) fn network_of(ip: IpAddr) -> Option<Network> {
    let private = match ip {
        IpAddr::V4(ip) => ip.is_private() || matches!(ip.octets(), [100, 64..=127, ..]),
        IpAddr::V6(ip) => ip.segments()[0] & 0xfe00 == 0xfc00,
    };
    if ip.is_loopback() {
        Some(Network::Local)
    } else if private {
        Some(Network::Private)
    } else {
        public_ip(ip).then_some(Network::Public)
    }
}

fn network_of_record(record: &SocketAddr) -> Option<Network> {
    match record {
        SocketAddr::V6(v6) if v6.scope_id() != 0 => None,
        _ => network_of(record.ip()),
    }
}

/// Un nom qui mène à la fois à Internet et à un réseau privé est refusé.
pub(crate) fn network_of_name(records: &[SocketAddr]) -> Option<Network> {
    let found: Vec<_> = records.iter().map(network_of_record).collect();
    let public = Some(Network::Public);
    if found.contains(&public) {
        return public.filter(|_| found.iter().all(|network| *network == public));
    }
    [Network::Local, Network::Private]
        .into_iter()
        .find(|network| found.contains(&Some(*network)))
}

/// Ces noms désignent toujours cet ordinateur. Aucun serveur DNS n’est interrogé.
pub(crate) fn local_name(host: &str) -> bool {
    let host = host.strip_suffix('.').unwrap_or(host);
    let parent = host.strip_suffix(".localhost");
    host == "localhost" || parent.is_some_and(|name| !name.is_empty())
}

/// Une adresse IP ou localhost ne passe pas par le DNS, qui contrôle les autres noms.
pub(crate) fn on_network(url: &Url, network: Network) -> bool {
    match url.host() {
        Some(Host::Ipv4(ip)) => network_of(ip.into()) == Some(network),
        Some(Host::Ipv6(ip)) => network_of(ip.into()) == Some(network),
        Some(Host::Domain(name)) => network == Network::Local || !local_name(name),
        None => false,
    }
}

fn well_formed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.as_str().len() <= MAX_URL
}

/// Adresse web saisie, sous sa forme finale. Son réseau n’est pas contrôlé ici.
pub(crate) fn web_address(raw: &str) -> Option<Url> {
    if raw.encode_utf16().take(MAX_URL + 1).count() > MAX_URL {
        return None;
    }
    let mut url = Url::parse(raw).ok()?;
    url.set_fragment(None);
    Some(url).filter(well_formed)
}

/// Départ d’une visite sur un site en ligne.
pub fn start_url(seed: &str) -> Result<Url, String> {
    let url = web_address(seed).ok_or(INVALID)?;
    let allowed = match url.host() {
        Some(Host::Domain(domain)) => {
            let host = domain.strip_suffix('.').unwrap_or(domain);
            host.contains('.')
                && !host.split('.').any(str::is_empty)
                && host != "home.arpa"
                && ![".localhost", ".local", ".internal", ".lan", ".home.arpa"]
                    .iter()
                    .any(|suffix| host.ends_with(suffix))
        }
        _ => on_network(&url, Network::Public),
    };
    allowed.then_some(url).ok_or_else(|| PRIVATE.into())
}

/// Réponses DNS utilisables sur ce réseau. Une seule réponse non publique écarte un site en ligne.
fn reachable(mut records: Vec<SocketAddr>, network: Network) -> io::Result<Addrs> {
    let total = records.len();
    records.retain(|record| network_of_record(record) == Some(network));
    if records.is_empty() || (network == Network::Public && records.len() < total) {
        let message = "Adresse hors du réseau autorisé.";
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, message));
    }
    Ok(Box::new(records.into_iter()))
}

struct Dns(Network);

impl Resolve for Dns {
    fn resolve(&self, name: Name) -> Resolving {
        let network = self.0;
        Box::pin(async move {
            let records = if network == Network::Local && local_name(name.as_str()) {
                // L’ordre du système. Certains serveurs n’écoutent que sur ::1.
                let loopback: [IpAddr; 2] =
                    [Ipv6Addr::LOCALHOST.into(), Ipv4Addr::LOCALHOST.into()];
                loopback.map(|ip| SocketAddr::new(ip, 0)).into()
            } else {
                tokio::net::lookup_host((name.as_str(), 0)).await?.collect()
            };
            // Validate the entire answer before returning any address. The connector
            // dials these exact sockets, keeping the hostname for Host and TLS.
            Ok(reachable(records, network)?)
        })
    }
}

fn client_builder(network: Network, agent: &str) -> ClientBuilder {
    // Le trafic local ne quitte pas l’ordinateur. Son certificat est presque toujours auto-signé.
    let local = network == Network::Local;
    Client::builder()
        .use_native_tls()
        .danger_accept_invalid_certs(local)
        .danger_accept_invalid_hostnames(local)
        .no_proxy()
        .dns_resolver2(Dns(network))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .pool_max_idle_per_host(0)
        .http1_only()
        .user_agent(agent)
        // Read wire bytes under the same limit even if a different crate
        // enables automatic decompression via Cargo feature unification.
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
}

fn build(builder: ClientBuilder) -> Result<Client, String> {
    let client = builder.build();
    client.map_err(|_| "Impossible d’initialiser le client HTTPS.".into())
}

fn unknown_name(error: &io::Error) -> bool {
    let text = error.to_string();
    UNKNOWN_NAME.iter().any(|message| text.contains(message))
}

fn transport_error(error: reqwest::Error) -> Failure {
    let mut cause = error.source();
    while let Some(err) = cause {
        if err.is::<native_tls::Error>() {
            return Error::Tls.into();
        }
        let io = err.downcast_ref::<io::Error>();
        // Le nom a quitté le réseau de la visite, ou la connexion est interdite.
        if io.is_some_and(|io| io.kind() == io::ErrorKind::PermissionDenied) {
            return Error::Fetch.into();
        }
        if io.is_some_and(unknown_name) {
            return Failure::Silent(Error::Dns);
        }
        // std::io::Error::source skips the wrapped error itself.
        cause = match io.and_then(io::Error::get_ref) {
            Some(inner) => Some(inner),
            None => err.source(),
        };
    }
    Failure::Silent(Error::Fetch)
}

fn header(headers: &HeaderMap, name: &str) -> String {
    let mut values = headers
        .get_all(name)
        .iter()
        .map(|value| String::from_utf8_lossy(value.as_bytes()));
    match name {
        "content-type" | "location" | "content-length" | "expires" => {
            values.next().unwrap_or_default().into_owned()
        }
        _ => values.collect::<Vec<_>>().join(", "),
    }
}

/// Une compression à la volée n’annonce aucune taille. Compter les octets reçus, sans les garder.
async fn measure(mut response: Response) -> String {
    let mut size = 0;
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => size += chunk.len(),
            Ok(None) => return size.to_string(),
            Err(_) => return String::new(),
        }
        if size >= MAX_BYTES {
            return MAX_BYTES.to_string();
        }
    }
}

async fn fetch(
    client: &Client,
    url: &Url,
    kind: Kind<'_>,
    limit: usize,
    login: Option<&Login>,
) -> Result<Reply, Failure> {
    let gzip = match kind {
        Kind::Html | Kind::File => true,
        Kind::Sitemap => !url.path().to_ascii_lowercase().ends_with(".gz"),
        Kind::Resource | Kind::Script(_) | Kind::Link => false,
    };
    let accept = if gzip { "gzip, identity" } else { "identity" };
    let mut request = client.get(url.clone()).header(ACCEPT_ENCODING, accept);
    if let Kind::Script(headers) = kind {
        for (name, value) in headers {
            request = request.header(name, value);
        }
    }
    if let Some((name, password)) = login {
        request = request.basic_auth(name, Some(password));
    }
    let start = Instant::now();
    let mut response = request.send().await.map_err(transport_error)?;
    let kept: &[&str] = match kind {
        Kind::File => &KEPT_FOR_FILES,
        Kind::Link => &["location"],
        _ => &KEPT,
    };
    let mut reply = Reply {
        status: response.status().as_u16(),
        headers: kept
            .iter()
            .map(|name| ((*name).to_owned(), header(response.headers(), name)))
            .collect(),
        body: Vec::new(),
        ms: Some((start.elapsed().as_secs_f64() * 1000.0).round() as u64),
    };
    if kind == Kind::Link {
        return Ok(reply);
    }
    if kind == Kind::File {
        if response.status().is_success() && reply.headers["content-length"].is_empty() {
            let size = measure(response).await;
            reply.headers.insert("content-length".into(), size);
        }
        return Ok(reply);
    }
    let mime = reply.headers["content-type"]
        .split(';')
        .next()
        .unwrap_or_default()
        .trim();
    if !response.status().is_success()
        || (kind == Kind::Html
            && !mime.eq_ignore_ascii_case("text/html")
            && !mime.eq_ignore_ascii_case("application/xhtml+xml"))
    {
        return Ok(reply);
    }

    let encoding = header(response.headers(), "content-encoding");
    let value = encoding.trim();
    if !(value.is_empty()
        || value.eq_ignore_ascii_case("identity")
        || (matches!(kind, Kind::Html | Kind::Sitemap) && value.eq_ignore_ascii_case("gzip")))
    {
        return Err(Error::Body.into());
    }
    if !value.is_empty() {
        reply.headers.insert("content-encoding".into(), encoding);
    }
    // No decompression here. The page and sitemap readers call inflate, with its own limit.
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(Error::Size.into());
    }
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if chunk.len() > limit - reply.body.len() {
            return Err(Error::Size.into());
        }
        reply.body.extend_from_slice(&chunk);
    }
    Ok(reply)
}

/// Attentes réseau que la personne peut interrompre.
struct Waits(Option<Runtime>);

impl Waits {
    fn new() -> Result<Self, String> {
        let runtime = Builder::new_current_thread().enable_all().build();
        let runtime = runtime.map_err(|_| "Impossible d’initialiser le réseau.")?;
        Ok(Self(Some(runtime)))
    }

    fn run<T, E: From<Error>>(
        &self,
        deadline: Duration,
        cancelled: &dyn Fn() -> bool,
        work: impl Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        let runtime = self.0.as_ref().ok_or(Error::Fetch)?;
        runtime.block_on(async {
            let stop = async {
                while !cancelled() {
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            };
            tokio::select! {
                biased;
                _ = stop => Err(Error::Cancelled.into()),
                _ = tokio::time::sleep(deadline) => Err(Error::Fetch.into()),
                result = work => result,
            }
        })
    }
}

impl Drop for Waits {
    fn drop(&mut self) {
        // Do not wait for an outstanding OS getaddrinfo call after cancellation.
        if let Some(runtime) = self.0.take() {
            runtime.shutdown_background();
        }
    }
}

/// Le Mac a une route vers Internet. Ces adresses, réservées aux documentations, ne reçoivent aucun
/// paquet : connect() ne fait ici que chercher la route.
pub fn online() -> bool {
    let routes = [("0.0.0.0:0", "192.0.2.1:9"), ("[::]:0", "[2001:db8::1]:9")];
    let reaches = |(from, to)| UdpSocket::bind(from).and_then(|socket| socket.connect(to));
    routes.into_iter().any(|route| reaches(route).is_ok())
}

/// Le nom de ce site mène quelque part. Rien ne lui est envoyé.
pub fn resolves(seed: &str) -> bool {
    match Url::parse(seed).ok().as_ref().and_then(Url::host) {
        Some(Host::Domain(name)) => lookup(name, &|| false).is_ok_and(|found| !found.is_empty()),
        Some(_) => true,
        None => false,
    }
}

/// Réponses DNS d’un nom, sans aucune connexion.
pub(crate) fn lookup(host: &str, cancelled: &dyn Fn() -> bool) -> Result<Vec<SocketAddr>, Error> {
    let waits = Waits::new().map_err(|_| Error::Fetch)?;
    waits.run(DEADLINE, cancelled, async {
        let records = tokio::net::lookup_host((host, 0)).await;
        Ok(records.map_err(|_| Error::Fetch)?.collect())
    })
}

/// Identifiant et mot de passe d’un site protégé.
type Login = (String, String);

/// Comment une visite se présente au site.
#[derive(Clone, Copy, Default)]
pub struct Identity<'a> {
    /// Agent d’un téléphone.
    pub mobile: bool,
    /// identifiant:mot de passe. Il n’est écrit nulle part.
    pub login: Option<&'a str>,
}

pub struct Http {
    origin: Origin,
    network: Network,
    client: Client,
    /// Il ne part que vers cette origine.
    login: Option<Login>,
    deadline: Duration,
    waits: Waits,
    /// Attente d’un serveur de la personne. Absente pour un site ou une préproduction en ligne.
    restart: Option<Duration>,
    /// Dernière adresse qui a répondu.
    known: RefCell<Option<(Url, Kind<'static>)>>,
}

impl Http {
    /// Une seule origine, contactée sur ce réseau et sur aucun autre.
    pub fn new(url: &Url, network: Network, identity: Identity) -> Result<Self, String> {
        if !on_network(url, network) {
            return Err(PRIVATE.into());
        }
        let agent = if identity.mobile {
            MOBILE_AGENT.as_str()
        } else {
            AGENT
        };
        let mut http = Self::build(url, network, client_builder(network, agent))?;
        let login = identity.login.and_then(|login| login.split_once(':'));
        http.login = login.map(|(name, password)| (name.into(), password.into()));
        Ok(http)
    }

    fn build(url: &Url, network: Network, builder: ClientBuilder) -> Result<Self, String> {
        Ok(Self {
            origin: url.origin(),
            network,
            client: build(builder)?,
            login: None,
            deadline: match network {
                Network::Local => LOCAL_DEADLINE,
                _ => DEADLINE,
            },
            waits: Waits::new()?,
            restart: (network != Network::Public).then_some(RESTART),
            known: RefCell::default(),
        })
    }

    pub fn get(&self, url: &Url, kind: Kind, cancelled: &dyn Fn() -> bool) -> Result<Reply, Error> {
        if url.origin() != self.origin || !well_formed(url) {
            return Err(Error::Fetch);
        }
        if self.known.borrow().is_none() {
            return self.keep(url, kind, self.first(url, kind, cancelled));
        }
        // Un serveur de développement redémarre souvent, parfois à cause de la correction en cours.
        // La visite l’attend. Sinon, toutes les pages restantes passeraient pour des échecs. Une page
        // qui coupe sa propre connexion, ou qui fait tomber le serveur à chaque essai, échoue seule.
        for _ in 1..MAX_TRIES {
            match self.attempt(url, kind, cancelled) {
                Err(Failure::Silent(_)) if self.returns(cancelled)? => {}
                answer => return self.keep(url, kind, answer),
            }
        }
        self.keep(url, kind, self.attempt(url, kind, cancelled))
    }

    fn attempt(
        &self,
        url: &Url,
        kind: Kind,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Reply, Failure> {
        let limit = size_limit(kind, self.network);
        let work = fetch(&self.client, url, kind, limit, self.login.as_ref());
        self.waits.run(self.deadline, cancelled, work)
    }

    fn keep(&self, url: &Url, kind: Kind, answer: Result<Reply, Failure>) -> Result<Reply, Error> {
        match answer {
            Ok(reply) => {
                self.known.replace(Some((url.clone(), kind.bare())));
                Ok(reply)
            }
            Err(Failure::Silent(_)) => Err(Error::Fetch),
            Err(Failure::Final(error)) => Err(error),
        }
    }

    /// Premier contact. Un serveur local ou privé démarre peut-être.
    fn first(&self, url: &Url, kind: Kind, cancelled: &dyn Fn() -> bool) -> Result<Reply, Failure> {
        let wait = self.restart.map_or(Duration::ZERO, |time| time.min(START));
        let end = Instant::now() + wait;
        loop {
            match self.attempt(url, kind, cancelled) {
                Err(Failure::Silent(_)) if Instant::now() < end => self.pause(cancelled)?,
                answer => return answer,
            }
        }
    }

    fn pause(&self, cancelled: &dyn Fn() -> bool) -> Result<(), Error> {
        self.waits.run(Duration::MAX, cancelled, async {
            tokio::time::sleep(RETRY_PAUSE).await;
            Ok(())
        })
    }

    /// Attendre l’adresse qui répondait. Faux s’il n’y a rien à attendre.
    fn returns(&self, cancelled: &dyn Fn() -> bool) -> Result<bool, Error> {
        let known = self.known.borrow();
        let Some((restart, (url, kind))) = self.restart.zip(known.as_ref()) else {
            return Ok(false);
        };
        let end = Instant::now() + restart;
        loop {
            match self.attempt(url, *kind, cancelled) {
                Err(Failure::Final(Error::Cancelled)) => return Err(Error::Cancelled),
                Err(Failure::Silent(_)) if Instant::now() >= end => return Err(Error::Gone),
                Err(Failure::Silent(_)) => {}
                _ => return Ok(true),
            }
            self.pause(cancelled)?;
        }
    }
}

/// Les autres sites, sur Internet seulement. Aucun identifiant ne part vers eux.
pub(crate) struct Web {
    client: Client,
    waits: Waits,
}

impl Web {
    pub(crate) fn new() -> Result<Self, String> {
        Ok(Self {
            client: build(client_builder(Network::Public, AGENT))?,
            waits: Waits::new()?,
        })
    }

    pub(crate) fn get(
        &self,
        url: &Url,
        kind: Kind,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Reply, Error> {
        if !on_network(url, Network::Public) || !well_formed(url) {
            return Err(Error::Fetch);
        }
        let limit = size_limit(kind, Network::Public);
        let work = fetch(&self.client, url, kind, limit, None);
        self.waits
            .run(DEADLINE, cancelled, work)
            .map_err(|failure| match failure {
                Failure::Silent(error) | Failure::Final(error) => error,
            })
    }

    /// Des noms d’essai menés à des serveurs de cet ordinateur.
    #[cfg(test)]
    pub(crate) fn resolved(names: &[(&str, SocketAddr)]) -> Self {
        let builder = names.iter().fold(
            client_builder(Network::Public, AGENT),
            |builder, (name, address)| builder.resolve(name, *address),
        );
        Self {
            client: build(builder).unwrap(),
            waits: Waits::new().unwrap(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::thread;

    fn zip(body: &[u8]) -> Vec<u8> {
        let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
        gz.write_all(body).unwrap();
        gz.finish().unwrap()
    }

    #[test]
    fn inflates_like_node_under_one_limit() {
        let mut members = zip(b"abc");
        members.extend(zip(b"def"));
        assert_eq!(inflate(&members).unwrap(), b"abcdef");
        members.extend([0; 10]);
        assert_eq!(inflate(&members).unwrap(), b"abcdef");
        members.extend(b"reste");
        assert_eq!(inflate(&members).unwrap(), b"abcdef");
        for broken in [
            &members[..20],
            b"<p>Pas du gzip</p>",
            &[zip(b"abc"), b"reste".to_vec()].concat(),
            b"",
        ] {
            assert_eq!(inflate(broken).unwrap_err(), Error::Body);
        }
        let mut full = zip(&vec![b' '; MAX_BYTES]);
        assert_eq!(inflate(&full).unwrap().len(), MAX_BYTES);
        full.extend(zip(b"x"));
        assert_eq!(inflate(&full).unwrap_err(), Error::Size);
        assert_eq!(
            inflate(&zip(&vec![0; MAX_BYTES * 8])).unwrap_err(),
            Error::Size
        );
    }

    #[test]
    fn normalizes_start_and_rejects_non_public_hosts_and_credentials() {
        let start = start_url("HTTPS://Exemple.TEST:443/a/../été#haut").unwrap();
        assert_eq!(start.as_str(), "https://exemple.test/%C3%A9t%C3%A9");
        for bad in [
            "test",
            "file:///test",
            "https://nom:mdp@exemple.test/",
            "http://localhost",
            "https://nom.localhost.",
            "http://dev.local",
            "http://dev.lan",
            "http://dev.internal",
            "https://dev.home.arpa",
            "http://127.1",
            "http://2130706433",
            "http://0x7f000001",
            "http://0.0.0.0",
            "http://[::1]",
            "http://[::ffff:127.0.0.1]",
            "http://[fc00::1]",
            "http://[fe80::1]",
            "http://169.254.169.254",
        ] {
            assert!(start_url(bad).is_err(), "{bad}");
        }
        assert!(start_url(&format!("https://exemple.test/{}", "a".repeat(4096))).is_err());
    }

    #[test]
    fn only_dials_complete_and_public_dns_answers() {
        let addr = |ip: &str| SocketAddr::new(ip.parse().unwrap(), 0);
        let valid = vec![addr("1.1.1.1"), addr("2606:4700:4700::1111")];
        let public = |records| reachable(records, Network::Public);
        assert_eq!(public(valid.clone()).unwrap().collect::<Vec<_>>(), valid);
        assert!(public(vec![]).is_err());
        for ip in [
            "0.0.0.0",
            "10.0.0.1",
            "127.0.0.1",
            "169.254.1.1",
            "100.64.0.4",
            "172.16.0.2",
            "192.168.10.1",
            "192.0.0.1",
            "192.0.2.1",
            "192.31.196.1",
            "192.52.193.1",
            "192.88.99.1",
            "192.175.48.1",
            "198.19.1.1",
            "198.51.100.1",
            "203.0.113.1",
            "224.1.2.3",
            "255.255.255.255",
            "::1",
            "::ffff:1.1.1.1",
            "64:ff9b::1",
            "2001:db8::1",
            "2001:1ff::1",
            "2002::1",
            "2620:4f:8000::1",
            "3fff:fff::1",
            "fe80::1",
        ] {
            let mut records = valid.clone();
            records.push(addr(ip));
            assert!(public(records).is_err(), "{ip}");
        }
    }

    #[test]
    fn a_visit_stays_on_the_network_where_its_server_was_found() {
        let addr = |ip: &str| SocketAddr::new(ip.parse().unwrap(), 0);
        let answers = ["1.1.1.1", "127.0.0.1", "10.0.0.5", "169.254.169.254"].map(addr);
        let kept = |network| -> Vec<_> {
            let found = reachable(answers.to_vec(), network);
            found.map_or(vec![], |found| found.map(|a| a.ip().to_string()).collect())
        };
        assert_eq!(kept(Network::Local), ["127.0.0.1"]);
        assert_eq!(kept(Network::Private), ["10.0.0.5"]);
        assert!(kept(Network::Public).is_empty());
        let mut link: std::net::SocketAddrV6 = "[fd00::1]:0".parse().unwrap();
        link.set_scope_id(4);
        assert!(reachable(vec![link.into()], Network::Private).is_err());
        for (host, network) in [
            ("127.8.0.1", Some(Network::Local)),
            ("::1", Some(Network::Local)),
            ("100.100.1.2", Some(Network::Private)),
            ("fd7a:115c:a1e0::1", Some(Network::Private)),
            ("172.32.0.1", Some(Network::Public)),
            ("::ffff:127.0.0.1", None),
            ("::", None),
            ("fe80::1", None),
        ] {
            assert_eq!(network_of(host.parse().unwrap()), network, "{host}");
        }
        // Une adresse IP ne passe pas par le DNS. Le client la refuse dès sa création.
        for (url, network) in [
            ("http://127.0.0.1:3000", Network::Public),
            ("http://localhost:3000", Network::Public),
            ("http://dev.localhost.", Network::Private),
            ("http://10.0.0.5", Network::Local),
            ("http://169.254.169.254", Network::Private),
        ] {
            let url = Url::parse(url).unwrap();
            assert!(Http::new(&url, network, Identity::default()).is_err());
        }
    }

    #[test]
    fn localhost_reaches_a_server_listening_on_a_single_loopback_address() {
        for address in ["127.0.0.1:0", "[::1]:0"] {
            let listener = TcpListener::bind(address).unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = thread::spawn(move || {
                let mut stream = accept(&listener);
                let mut request = BufReader::new(&stream).lines().map(Result::unwrap);
                let host = request.find(|line| line.to_ascii_lowercase().starts_with("host:"));
                assert!(request.any(|line| line.is_empty()));
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\n\r\nok")
                    .unwrap();
                host.unwrap()
            });
            let url = Url::parse(&format!("http://dev.localhost:{port}/")).unwrap();
            let client = Http::new(&url, Network::Local, Identity::default()).unwrap();
            assert_eq!(client.get(&url, Kind::Html, &|| false).unwrap().body, b"ok");
            let host = server.join().unwrap();
            assert!(host.ends_with(&format!("dev.localhost:{port}")), "{host}");
        }
    }

    /// Une étape d’un serveur instable. À la fin du scénario, plus personne n’écoute.
    enum Step {
        Answer(&'static str),
        Cut(&'static str),
        /// Le port est fermé.
        Down,
        /// Le port reste ouvert et coupe chaque connexion, comme derrière Docker.
        Docker,
    }

    fn unstable(steps: Vec<Step>) -> (Http, Url, thread::JoinHandle<()>) {
        const ABSENCE: Duration = Duration::from_millis(500);
        let mut listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let url = Url::parse(&format!("http://{address}/")).unwrap();
        let mut client = Http::new(&url, Network::Local, Identity::default()).unwrap();
        client.restart = Some(Duration::from_millis(1500));
        let server = thread::spawn(move || {
            for step in steps {
                match step {
                    Step::Answer(path) | Step::Cut(path) => {
                        let mut stream = accept(&listener);
                        let mut request = BufReader::new(&stream).lines().map(Result::unwrap);
                        assert_eq!(request.next().unwrap(), format!("GET {path} HTTP/1.1"));
                        assert!(request.any(|line| line.is_empty()));
                        if matches!(step, Step::Answer(_)) {
                            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").unwrap();
                        }
                    }
                    Step::Down => {
                        drop(listener);
                        thread::sleep(ABSENCE);
                        listener = TcpListener::bind(address).unwrap();
                    }
                    Step::Docker => {
                        let end = Instant::now() + ABSENCE;
                        listener.set_nonblocking(true).unwrap();
                        while Instant::now() < end {
                            drop(listener.accept());
                            thread::sleep(Duration::from_millis(2));
                        }
                    }
                }
            }
        });
        (client, url, server)
    }

    #[test]
    fn waits_for_a_server_that_restarts_and_blames_only_the_page_that_cuts_its_connection() {
        use Step::*;
        for absence in [Down, Docker] {
            let (client, url, server) = unstable(vec![
                Answer("/"),
                absence,
                Answer("/"),
                Answer("/a"),
                // Cette page coupe sa connexion à chaque essai. Le serveur, lui, répond toujours.
                Cut("/b"),
                Answer("/a"),
                Cut("/b"),
                // Ici, elle fait tomber le serveur, puis quelque chose le relance.
                Down,
                Answer("/a"),
                Cut("/b"),
                Answer("/c"),
            ]);
            let get = |path: &str| {
                let reply = client.get(&url.join(path).unwrap(), Kind::Html, &|| false);
                reply.map(|reply| reply.body)
            };
            assert_eq!(get("/").unwrap(), b"ok");
            assert_eq!(get("/a").unwrap(), b"ok");
            assert_eq!(get("/b"), Err(Error::Fetch));
            assert_eq!(get("/c").unwrap(), b"ok");
            server.join().unwrap();
            assert_eq!(get("/d"), Err(Error::Gone));
            // La personne peut interrompre l’attente.
            let end = Instant::now() + Duration::from_millis(400);
            let stop = || Instant::now() >= end;
            let paused = client.get(&url, Kind::Html, &stop);
            assert_eq!(paused.unwrap_err(), Error::Cancelled);
            assert!(end.elapsed() < Duration::from_millis(400));
        }
    }

    #[test]
    fn waits_briefly_for_a_server_that_starts_and_never_for_a_public_site() {
        use Step::*;
        let never = &|| false;
        for absence in [Down, Docker] {
            let (client, url, server) = unstable(vec![absence, Answer("/")]);
            assert_eq!(client.get(&url, Kind::Html, never).unwrap().body, b"ok");
            server.join().unwrap();
        }
        let (mut client, url, server) = unstable(vec![]);
        server.join().unwrap();
        client.restart = Some(Duration::from_millis(700));
        let started = Instant::now();
        let refused = client.get(&url, Kind::Html, never);
        assert_eq!(refused.unwrap_err(), Error::Fetch);
        let waited = started.elapsed().as_millis();
        assert!((700..1500).contains(&waited), "{waited} ms");
        // La personne peut interrompre ce premier contact.
        let started = Instant::now();
        let stop = || started.elapsed() > Duration::from_millis(100);
        let paused = client.get(&url, Kind::Html, &stop);
        assert_eq!(paused.unwrap_err(), Error::Cancelled);
        assert!(started.elapsed() < Duration::from_millis(400));

        let (listener, public, page) = local("http://fixture.test/");
        drop(listener);
        let started = Instant::now();
        for known in [None, Some((page.clone(), Kind::Html))] {
            public.known.replace(known);
            let refused = public.get(&page, Kind::Html, never);
            assert_eq!(refused.unwrap_err(), Error::Fetch);
        }
        assert!(started.elapsed() < Duration::from_millis(300));
    }

    #[test]
    fn rejects_scope_changes_even_with_an_existing_client() {
        let site = start_url("https://exemple.test").unwrap();
        let client = Http::new(&site, Network::Public, Identity::default()).unwrap();
        for other in [
            "http://exemple.test/",
            "https://exemple.test:8443/",
            "https://autre.test/",
            "https://nom:mdp@exemple.test/",
            "https://exemple.test/#non-normalise",
        ] {
            let url = Url::parse(other).unwrap();
            // Cancel before any socket could be opened if validation regressed.
            assert_eq!(
                client.get(&url, Kind::Html, &|| true).unwrap_err(),
                Error::Fetch
            );
        }
        let url = start_url("https://exemple.test/").unwrap();
        assert_eq!(
            client.get(&url, Kind::Html, &|| true).unwrap_err(),
            Error::Cancelled
        );
    }

    // Only the test client maps a synthetic name to a local socket. Use a real
    // HTTP exchange to test request headers and the wire-byte limits.
    fn local(path: &str) -> (TcpListener, Http, Url) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let builder = client_builder(Network::Public, AGENT)
            .resolve("fixture.test", listener.local_addr().unwrap());
        let url = start_url(path).unwrap();
        let client = Http::build(&url, Network::Public, builder).unwrap();
        (listener, client, url)
    }

    fn accept(listener: &TcpListener) -> std::net::TcpStream {
        // A broken test client must not leave the server thread in accept forever.
        listener.set_nonblocking(true).unwrap();
        let limit = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    stream
                        .set_write_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    return stream;
                }
                Err(e)
                    if e.kind() == io::ErrorKind::WouldBlock
                        && std::time::Instant::now() < limit =>
                {
                    thread::sleep(Duration::from_millis(5))
                }
                Err(e) => panic!("Local connection failed: {e}"),
            }
        }
    }

    fn exchange(
        path: &str,
        kind: Kind,
        headers: &str,
        body: Vec<u8>,
    ) -> (Result<Reply, Error>, String) {
        let (listener, client, url) = local(&format!("http://fixture.test/{path}"));
        let head = format!("HTTP/1.1 {headers}\r\nConnection: close\r\n\r\n");
        let socket = thread::spawn(move || {
            let mut stream = accept(&listener);
            let request = BufReader::new(&stream)
                .lines()
                .map(Result::unwrap)
                .take_while(|line| !line.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            stream.write_all(head.as_bytes()).unwrap();
            // The client may intentionally discard bodies.
            let _ = stream.write_all(&body);
            request.to_ascii_lowercase()
        });
        let result = client.get(&url, kind, &|| false);
        (result, socket.join().unwrap())
    }

    #[test]
    fn requests_only_selected_headers_and_combines_robots_headers() {
        let (response, request) = exchange(
            "page?q=1", Kind::Html,
            "200 OK\r\nContent-Type: Text/HTML; charset=utf-8\r\nX-Robots-Tag: noindex\r\nX-Robots-Tag: follow\r\nSet-Cookie: session=test\r\nStrict-Transport-Security: max-age=60",
            b"<title>Orme</title>".to_vec(),
        );
        let response = response.unwrap();
        assert!(request.starts_with("get /page?q=1 http/1.1"));
        assert!(request.contains("host: fixture.test"));
        assert!(request.contains("user-agent: sillagebot/0.5"));
        assert!(request.contains("accept-encoding: gzip, identity"));
        assert!(!request.contains("cookie:") && !request.contains("authorization:"));
        assert_eq!(response.headers["x-robots-tag"], "noindex, follow");
        assert_eq!(response.headers["strict-transport-security"], "max-age=60");
        assert!(response.ms.is_some_and(|ms| ms < 5_000));
        assert!(!response.headers.contains_key("set-cookie"));
        assert_eq!(response.body, b"<title>Orme</title>");
    }

    #[test]
    fn a_phone_and_a_password_only_change_the_request_that_needs_them() {
        let headers = |identity: Identity| {
            let (listener, _, url) = local("http://fixture.test/");
            let mut client = Http::new(&url, Network::Public, identity).unwrap();
            let agent = if identity.mobile {
                &*MOBILE_AGENT
            } else {
                AGENT
            };
            client.client = client_builder(Network::Public, agent)
                .resolve("fixture.test", listener.local_addr().unwrap())
                .build()
                .unwrap();
            let socket = thread::spawn(move || {
                let mut stream = accept(&listener);
                let lines = BufReader::new(&stream).lines().map(Result::unwrap);
                let head: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
                stream
                    .write_all(b"HTTP/1.1 204 Vide\r\nConnection: close\r\n\r\n")
                    .unwrap();
                head
            });
            client.get(&url, Kind::Html, &|| false).unwrap();
            let head = socket.join().unwrap();
            move |name: &str| {
                head.iter().find_map(|line| {
                    let (found, value) = line.split_once(": ")?;
                    found.eq_ignore_ascii_case(name).then(|| value.to_owned())
                })
            }
        };
        let plain = headers(Identity::default());
        assert_eq!(plain("user-agent").unwrap(), "SillageBot/0.5");
        assert_eq!(plain("authorization"), None);
        let phone = headers(Identity {
            mobile: true,
            login: Some("été:mot de:passe"),
        });
        let agent = phone("user-agent").unwrap();
        assert!(agent.starts_with("Mozilla/5.0 (Linux; Android "), "{agent}");
        assert!(agent.ends_with(" (compatible; SillageBot/0.5)"), "{agent}");
        // été:mot de:passe en UTF-8, comme Buffer.from dans src/transport.ts.
        let expected = "Basic w6l0w6k6bW90IGRlOnBhc3Nl";
        assert_eq!(phone("authorization").unwrap(), expected);
    }

    #[test]
    fn a_link_gives_its_status_and_destination_without_its_body() {
        let header =
            "302 Found\r\nLocation: /ailleurs\r\nContent-Type: text/html\r\nSet-Cookie: a=b";
        let (response, request) = exchange("lien", Kind::Link, header, vec![b' '; 40]);
        let response = response.unwrap();
        assert_eq!((response.status, response.body.len()), (302, 0));
        let kept = BTreeMap::from([("location".to_owned(), "/ailleurs".to_owned())]);
        assert_eq!(response.headers, kept);
        assert!(request.contains("accept-encoding: identity"));
        // Une réponse sans fin n’est pas attendue.
        let endless = "200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 90000000";
        let started = Instant::now();
        let response = exchange("video", Kind::Link, endless, vec![0; 1000]).0;
        assert_eq!(response.unwrap().status, 200);
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn an_unknown_name_is_told_apart_from_a_silent_server() {
        // Le système refuse lui-même une partie de plus de 63 caractères. Rien ne part sur le réseau.
        let name = format!("{}.example", "a".repeat(64));
        let error = std::net::ToSocketAddrs::to_socket_addrs(&(name.as_str(), 80)).unwrap_err();
        assert!(unknown_name(&error), "{error}");
        let web = Web::new().unwrap();
        let url = Url::parse(&format!("http://{name}/")).unwrap();
        let answer = web.get(&url, Kind::Link, &|| false);
        assert_eq!(answer.unwrap_err(), Error::Dns);
        // Pendant la visite du site, ce nom reste une panne ordinaire.
        let own = Http::new(&url, Network::Public, Identity::default()).unwrap();
        let answer = own.get(&url, Kind::Html, &|| false);
        assert_eq!(answer.unwrap_err(), Error::Fetch);

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let web = Web::resolved(&[("ferme.example", listener.local_addr().unwrap())]);
        drop(listener);
        let closed = Url::parse("http://ferme.example/").unwrap();
        let answer = web.get(&closed, Kind::Link, &|| false);
        assert_eq!(answer.unwrap_err(), Error::Fetch);
        for private in ["http://127.0.0.1/", "http://10.0.0.1/", "ftp://a.example/"] {
            let answer = web.get(&Url::parse(private).unwrap(), Kind::Link, &|| panic!());
            assert_eq!(answer.unwrap_err(), Error::Fetch, "{private}");
        }
    }

    #[test]
    fn returns_redirects_and_non_html_without_reading_bodies() {
        let (response, _) = exchange(
            "go",
            Kind::Html,
            "301 Moved\r\nLocation: /target\r\nContent-Type: text/html",
            b"redirect".to_vec(),
        );
        let response = response.unwrap();
        assert_eq!(response.status, 301);
        assert_eq!(response.headers["location"], "/target");
        assert!(response.body.is_empty());
        for status in [
            "429 Slow\r\nContent-Type: text/html",
            "503 Busy",
            "200 OK\r\nContent-Type: application/pdf",
            "200 OK",
        ] {
            let response = exchange("asset", Kind::Html, status, b"ignored".to_vec())
                .0
                .unwrap();
            assert!(response.body.is_empty());
        }
    }

    #[test]
    fn files_keep_selected_headers_and_only_count_unannounced_bytes() {
        let header = "200 OK\r\nContent-Type: text/css\r\nCache-Control: public\r\nCache-Control: max-age=60\r\nX-Robots-Tag: noindex";
        let announced = format!("{header}\r\nContent-Length: 900000\r\nContent-Encoding: br");
        let (response, request) = exchange("site.css", Kind::File, &announced, vec![]);
        assert!(request.contains("accept-encoding: gzip, identity"));
        let response = response.unwrap();
        assert!(response.body.is_empty());
        assert_eq!(response.headers["content-length"], "900000");
        assert_eq!(response.headers["content-encoding"], "br");
        assert_eq!(response.headers["cache-control"], "public, max-age=60");
        assert!(!response.headers.contains_key("x-robots-tag"));

        let chunked = format!("{header}\r\nTransfer-Encoding: chunked");
        let chunks = |sizes: &[usize], end: &str| {
            let mut body = Vec::new();
            for size in sizes {
                body.extend(format!("{size:x}\r\n").into_bytes());
                body.resize(body.len() + size, b' ');
                body.extend(b"\r\n");
            }
            body.extend(end.as_bytes());
            body
        };
        for (body, size) in [
            (chunks(&[], "0\r\n\r\n"), "0"),
            (chunks(&[700, 41], "0\r\n\r\n"), "741"),
            // La suite n’est pas lue et le serveur peut encore l’envoyer.
            (chunks(&[MAX_BYTES, 9], "0\r\n\r\n"), "2097152"),
            // Une connexion coupée laisse la taille inconnue, sans perdre le statut.
            (chunks(&[700], ""), ""),
        ] {
            let response = exchange("a.js", Kind::File, &chunked, body).0.unwrap();
            assert_eq!((response.status, response.body.len()), (200, 0));
            assert_eq!(response.headers["content-length"], size);
        }
        let missing = exchange("b.js", Kind::File, "404 Not Found", vec![b' '; 40]).0;
        let missing = missing.unwrap();
        assert_eq!(missing.status, 404);
        assert_eq!(missing.headers["content-length"], "");
    }

    #[test]
    fn pages_and_sitemaps_accept_a_single_gzip_layer_on_the_wire() {
        let header = "200 OK\r\nContent-Type: text/html\r\nContent-Encoding: gzip";
        let bytes = vec![0x1f, 0x8b, 0x08, 0x00];
        let (response, request) = exchange("doc", Kind::Resource, header, bytes.clone());
        assert_eq!(response.unwrap_err(), Error::Body);
        assert!(request.contains("accept-encoding: identity"));
        for (path, kind, accept) in [
            ("doc", Kind::Html, "gzip, identity"),
            ("plan.xml", Kind::Sitemap, "gzip, identity"),
            ("plan.xml.GZ?v=2", Kind::Sitemap, "identity"),
        ] {
            let (response, request) = exchange(path, kind, header, bytes.clone());
            assert!(request.contains(&format!("accept-encoding: {accept}")));
            let response = response.unwrap();
            assert_eq!(response.headers["content-encoding"], "gzip");
            assert_eq!(response.body, bytes);
        }
        // Comme pour robots.txt, une page en cours de rendu reçoit ses scripts sans compression.
        let asked = [("accept", "text/html"), ("hx-request", "true")];
        let asked = asked.map(|(name, value)| (name.to_owned(), value.to_owned()));
        let (response, request) = exchange("a.js", Kind::Script(&asked), header, bytes.clone());
        assert_eq!(response.unwrap_err(), Error::Body);
        assert!(request.contains("accept-encoding: identity"));
        assert!(request.contains("hx-request: true") && request.contains("accept: text/html"));
        assert!(!request.contains("accept: */*"));
        let double = format!("{header}\r\nContent-Encoding: gzip");
        assert_eq!(
            exchange("a", Kind::Sitemap, &double, bytes).0.unwrap_err(),
            Error::Body
        );
    }

    #[test]
    fn enforces_wire_budget_for_announced_and_chunked_bodies() {
        let headers = "200 OK\r\nContent-Type: application/xhtml+xml";
        let oversized = format!("{headers}\r\nContent-Length: {}", MAX_BYTES + 1);
        assert_eq!(
            exchange("a", Kind::Html, &oversized, vec![]).0.unwrap_err(),
            Error::Size
        );
        let chunked = format!("{headers}\r\nTransfer-Encoding: chunked");
        let mut body = format!("{MAX_BYTES:x}\r\n").into_bytes();
        body.resize(body.len() + MAX_BYTES, b' ');
        let mut extra = body.clone();
        body.extend_from_slice(b"\r\n0\r\n\r\n");
        extra.extend_from_slice(b"\r\n1\r\na\r\n0\r\n\r\n");
        assert_eq!(
            exchange("b", Kind::Html, &chunked, body)
                .0
                .unwrap()
                .body
                .len(),
            MAX_BYTES
        );
        assert_eq!(
            exchange("c", Kind::Html, &chunked, extra).0.unwrap_err(),
            Error::Size
        );
    }

    #[test]
    fn runs_the_native_crawler_over_one_isolated_http_origin() {
        let (listener, client, url) = local("http://fixture.test/");
        let responses = [
            ("/robots.txt", "200 OK\r\nContent-Type: text/plain", b"User-agent: *\nDisallow: /blocked".as_slice()),
            ("/", "200 OK\r\nContent-Type: text/html; charset=windows-1252",
                b"<title>\xc9t\xe9</title><a href='/go'>go</a><a href='/blocked'>off</a><a href='//other.test/'>external</a>"),
            ("/go", "301 Moved\r\nLocation: /target#fragment", b""),
            ("/target", "200 OK\r\nContent-Type: text/html\r\nX-Robots-Tag: noindex", b"<h1>Orme</h1>"),
            ("/plan.xml", "200 OK\r\nContent-Type: application/xml",
                b"<urlset><url><loc>http://fixture.test/orphan</loc></url></urlset>"),
            ("/orphan", "404 Missing", b""),
        ];
        let server = thread::spawn(move || {
            for (path, head, body) in responses {
                let mut stream = accept(&listener);
                let mut request = BufReader::new(&stream).lines().map(Result::unwrap);
                assert_eq!(request.next().unwrap(), format!("GET {path} HTTP/1.1"));
                assert!(request.any(|line| line.is_empty()));
                write!(stream, "HTTP/1.1 {head}\r\nConnection: close\r\n\r\n").unwrap();
                stream.write_all(body).unwrap();
            }
        });
        let args = serde_json::json!([url.as_str(), 10, {"javascript": false, "sitemap": "http://fixture.test/plan.xml"}]);
        let result = crate::crawl::simulate(
            "/absent".as_ref(),
            None,
            Some(&args),
            None,
            &|| false,
            &mut |_, _| {},
            &mut |url, kind| client.get(url, kind, &|| false),
        )
        .unwrap();
        server.join().unwrap();
        let pages = result["pages"].as_array().unwrap();
        assert_eq!(pages.len(), 5);
        assert_eq!(pages[0]["title"], "Été");
        assert_eq!(pages[1]["redirect"], "http://fixture.test/target");
        assert_eq!(pages[2]["error"], "robots");
        assert_eq!(pages[3]["noindex"], true);
        assert_eq!(pages[3]["h1"][0], "Orme");
        assert_eq!(pages[4]["status"], 404);
        assert_eq!(result["truncated"], false);
    }

    #[test]
    fn runs_within_the_desktop_blocking_pool() {
        let runtime = Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            tokio::task::spawn_blocking(|| {
                let (listener, client, url) = local("http://fixture.test/");
                let server = thread::spawn(move || {
                    let mut stream = accept(&listener);
                    let mut request = BufReader::new(&stream).lines().map(Result::unwrap);
                    assert!(request.any(|line| line.is_empty()));
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\n\r\nok"
                    )
                    .unwrap();
                });
                assert_eq!(client.get(&url, Kind::Html, &|| false).unwrap().body, b"ok");
                server.join().unwrap();
            })
            .await
            .unwrap()
        });
    }

    #[test]
    fn distinguishes_tls_handshake_failure() {
        let (listener, client, url) = local("https://fixture.test/");
        let socket = thread::spawn(move || {
            let mut stream = accept(&listener);
            let mut hello = [0; 5];
            stream.read_exact(&mut hello).unwrap();
            assert_eq!(hello[0], 0x16);
            stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
        });
        let result = client.get(&url, Kind::Html, &|| false);
        socket.join().unwrap();
        assert_eq!(result.unwrap_err(), Error::Tls);
    }

    #[test]
    fn cancels_and_times_out_pending_requests() {
        for cancel in [false, true] {
            let (listener, mut client, url) = local("http://fixture.test/wait");
            client.deadline = Duration::from_millis(if cancel { 3000 } else { 500 });
            let (received, pending) = std::sync::mpsc::channel();
            let (finish, done) = std::sync::mpsc::channel();
            let server = thread::spawn(move || {
                let mut stream = accept(&listener);
                let mut byte = [0; 1];
                stream.read_exact(&mut byte).unwrap();
                stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 42\r\n\r\npending").unwrap();
                received.send(()).unwrap();
                done.recv_timeout(Duration::from_secs(5)).unwrap();
            });
            let stop = || cancel && pending.try_recv().is_ok();
            let result = client.get(&url, Kind::Html, &stop);
            finish.send(()).unwrap();
            server.join().unwrap();
            assert_eq!(
                result.unwrap_err(),
                if cancel {
                    Error::Cancelled
                } else {
                    Error::Fetch
                }
            );
        }
    }
}
