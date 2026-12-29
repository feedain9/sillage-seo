//! Serveur de développement ou préproduction qui répond à la place du site en ligne.
//! Mêmes adresses et mêmes messages que src/address.ts et src/urls.ts.
use crate::http::{
    local_name, network_of, network_of_name, on_network, start_url, web_address, Error, Network,
    INVALID,
};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use url::{Host, Position, Url};

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Server {
    pub origin: String,
    pub network: Network,
    /// L’adresse publique vient de la canonique de sa page de départ. Personne ne l’a confirmée.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub declared: bool,
}

impl Server {
    /// Le serveur de la personne, sur son ordinateur ou son réseau.
    pub(crate) fn own(&self) -> bool {
        self.network != Network::Public
    }

    /// Ce qu’il faut vérifier quand ce serveur ne répond pas.
    pub(crate) fn silence(&self, error: Error) -> String {
        let origin = &self.origin;
        // Le certificat d’un serveur local n’est pas contrôlé. Un échec TLS vient alors du protocole.
        if self.network == Network::Local {
            return format!("{origin} ne répond pas. Démarre le serveur, ou vérifie le port et le choix entre http et https.");
        }
        if error == Error::Tls {
            return format!("Le certificat HTTPS de {origin} n’est pas vérifiable.");
        }
        let hint = match self.network {
            Network::Private => {
                " Sur un réseau privé, macOS demande aussi l’autorisation Réseau local."
            }
            _ => "",
        };
        format!("{origin} ne répond pas. Vérifie l’adresse et ta connexion.{hint}")
    }

    /// Le serveur a répondu au début de la visite, puis il a disparu. Cette adresse l’a peut-être
    /// fait tomber.
    pub(crate) fn departure(&self, address: &Url) -> String {
        let (origin, path) = (&self.origin, &address[Position::BeforePath..]);
        format!("{origin} ne répond plus depuis {path}. Redémarre le serveur, puis reprends ou relance le crawl.")
    }
}

/// Le site attend un mot de passe, ou refuse celui qui vient de lui être envoyé.
pub(crate) fn locked(origin: &str, sent: bool) -> String {
    if sent {
        return format!("{origin} refuse cet identifiant ou ce mot de passe (HTTP 401).");
    }
    format!("{origin} demande un mot de passe (HTTP 401).")
}

/// Vérifier un identifiant avant de l’envoyer. Sur Internet, il ne part que par HTTPS.
pub(crate) fn check_login(login: &str, origin: &str, network: Network) -> Result<(), String> {
    let plain = |text: &str| !text.is_empty() && !text.contains(|c: char| c.is_ascii_control());
    let short = login.encode_utf16().take(1001).count() <= 1000;
    let pair = login.split_once(':').filter(|_| short);
    if !pair.is_some_and(|(name, password)| plain(name) && plain(password)) {
        return Err("Indique un identifiant et un mot de passe.".into());
    }
    if network == Network::Public && !origin.starts_with("https:") {
        return Err(format!(
            "{origin} n’est pas en HTTPS. Le mot de passe passerait en clair sur Internet."
        ));
    }
    Ok(())
}

/// Correspondance entre les adresses du site et celles du serveur qui répond à sa place.
pub(crate) struct Links {
    site: Url,
    pub(crate) server: Url,
}

fn moved(url: &Url, to: &Url) -> Option<Url> {
    let path = &url[Position::BeforePath..];
    Url::parse(&format!("{}{path}", &to[..Position::BeforePath])).ok()
}

// Un serveur de développement emploie ces noms l’un pour l’autre.
fn place(url: &Url) -> (&str, Option<u16>) {
    let host = url.host_str().unwrap_or_default();
    let ip = host.trim_matches(['[', ']']).parse::<IpAddr>();
    let machine = ip.is_ok_and(|ip| ip.is_loopback() || ip.is_unspecified());
    (if machine { "localhost" } else { host }, url.port())
}

impl Links {
    /// Adresse à demander au serveur pour une page du site.
    pub(crate) fn address(&self, url: &Url) -> Option<Url> {
        moved(url, &self.server)
    }

    /// Adresse du site pour une adresse écrite par le serveur, quelle que soit son écriture.
    pub(crate) fn home(&self, url: &Url) -> Option<Url> {
        if place(url) != place(&self.server)
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return None;
        }
        let mut home = moved(url, &self.site)?;
        // Comme dans Node, une requête ou un fragment vides disparaissent.
        if home.query() == Some("") {
            home.set_query(None);
        }
        if home.fragment() == Some("") {
            home.set_fragment(None);
        }
        Some(home)
    }
}

/// Ramène au site une adresse du serveur. Les autres reviennent telles quelles.
pub(crate) fn home(links: Option<&Links>, url: Url) -> Url {
    links.and_then(|links| links.home(&url)).unwrap_or(url)
}

/// Personne ne peut détenir ce nom sur Internet. Le chercher ne révèle rien à un tiers.
pub(crate) fn unowned(url: &Url) -> bool {
    const SUFFIXES: [&str; 6] = [
        ".test",
        ".localhost",
        ".local",
        ".internal",
        ".lan",
        ".home.arpa",
    ];
    let Some(Host::Domain(name)) = url.host() else {
        return true;
    };
    let name = name.strip_suffix('.').unwrap_or(name);
    !name.contains('.') || SUFFIXES.iter().any(|suffix| name.ends_with(suffix))
}

/// L’adresse nomme elle-même un serveur, au lieu de suivre celui de la page.
pub(crate) fn written(raw: &str) -> bool {
    let raw = raw.trim_start_matches(|c| c <= ' ');
    let rest = ["https:", "http:"].iter().find_map(|scheme| {
        let (start, rest) = raw.split_at_checked(scheme.len())?;
        start.eq_ignore_ascii_case(scheme).then_some(rest)
    });
    let mut chars = rest.unwrap_or(raw).chars();
    matches!(
        (chars.next(), chars.next()),
        (Some('/' | '\\'), Some('/' | '\\'))
    )
}

/// Départ d’une visite faite sur un serveur, à l’adresse du site en ligne ou à la sienne.
pub(crate) fn served(seed: &str, server: &Server) -> Result<(Url, Links), String> {
    let address = web_address(&server.origin)
        .filter(|url| url.origin().ascii_serialization() == server.origin)
        .filter(|url| on_network(url, server.network))
        .ok_or("Adresse du serveur invalide.")?;
    let start = match web_address(seed) {
        Some(url) if url.origin() == address.origin() => url,
        _ => start_url(seed)?,
    };
    let links = Links {
        site: start.clone(),
        server: address,
    };
    Ok((start, links))
}

/// Trouver le réseau d’un serveur. Aucune requête ne lui est envoyée.
pub fn locate(
    raw: &str,
    lookup: &dyn Fn(&str) -> Result<Vec<SocketAddr>, Error>,
) -> Result<Server, String> {
    let mut url = web_address(raw).ok_or(INVALID)?;
    // Beaucoup de serveurs affichent 0.0.0.0 au démarrage pour dire « toutes les interfaces ».
    if matches!(url.host_str(), Some("0.0.0.0" | "[::]")) {
        url.set_host(Some("localhost")).map_err(|_| INVALID)?;
    }
    let network = match url.host().ok_or(INVALID)? {
        Host::Ipv4(ip) => network_of(ip.into()),
        Host::Ipv6(ip) => network_of(ip.into()),
        Host::Domain(name) if local_name(name) => Some(Network::Local),
        Host::Domain(name) => {
            let host = name.strip_suffix('.').unwrap_or(name);
            let records = lookup(host).unwrap_or_default();
            if records.is_empty() {
                return Err(format!("Aucun serveur trouvé à l’adresse {host}."));
            }
            network_of_name(&records)
        }
    };
    Ok(Server {
        origin: url.origin().ascii_serialization(),
        network: network.ok_or("Cette adresse ne peut pas être explorée.")?,
        declared: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn server(origin: &str, network: Network) -> Server {
        Server {
            origin: origin.into(),
            network,
            declared: false,
        }
    }

    #[test]
    fn classifies_every_address_and_refuses_the_ones_never_explored() {
        let lookup = |host: &str| {
            let ips: &[&str] = match host {
                "boutique.test" => &["127.0.0.1"],
                "staging.exemple.com" => &["10.0.0.5"],
                "tailscale.exemple.com" => &["100.100.1.2", "fd7a:115c:a1e0::1"],
                // Bonjour ajoute une adresse de lien, inutilisable sans nom d’interface.
                "mac.local" => &["fe80::1", "192.168.1.26"],
                "exemple.com" => &["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
                "melange.exemple.com" => &["93.184.215.14", "127.0.0.1"],
                "metadata.google.internal" => &["169.254.169.254"],
                _ => return Err(Error::Fetch),
            };
            let record = |ip: &&str| SocketAddr::new(ip.parse().unwrap(), 0);
            Ok(ips.iter().map(record).collect())
        };
        for (url, origin, network) in [
            (
                "http://localhost:3000/fr?a=1",
                "http://localhost:3000",
                "local",
            ),
            (
                "http://boutique.localhost:8080",
                "http://boutique.localhost:8080",
                "local",
            ),
            ("https://127.0.0.1:8443", "https://127.0.0.1:8443", "local"),
            ("http://[::1]:5173/", "http://[::1]:5173", "local"),
            ("http://0.0.0.0:4321", "http://localhost:4321", "local"),
            ("http://boutique.test", "http://boutique.test", "local"),
            (
                "https://staging.exemple.com",
                "https://staging.exemple.com",
                "private",
            ),
            (
                "http://192.168.1.20:8080",
                "http://192.168.1.20:8080",
                "private",
            ),
            (
                "http://tailscale.exemple.com",
                "http://tailscale.exemple.com",
                "private",
            ),
            ("http://mac.local:3000", "http://mac.local:3000", "private"),
            ("https://exemple.com/a", "https://exemple.com", "public"),
        ] {
            let found = json!(locate(url, &lookup).unwrap());
            assert_eq!(
                found,
                json!({"origin": origin, "network": network}),
                "{url}"
            );
        }
        for url in [
            "http://169.254.169.254/",
            "http://metadata.google.internal/",
            "http://melange.exemple.com/",
            "http://[fe80::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://224.0.0.1/",
            "http://192.0.2.1/",
            "http://inconnu.exemple.com/",
            "http://nom:mdp@localhost:3000/",
            "ftp://localhost/",
            "localhost:3000",
        ] {
            assert!(locate(url, &lookup).is_err(), "{url}");
        }
    }

    #[test]
    fn a_server_must_match_its_announced_network() {
        for (origin, network) in [
            ("http://10.0.0.5", Network::Local),
            ("http://127.0.0.1:3000", Network::Private),
            ("http://localhost:3000", Network::Public),
            ("http://169.254.169.254", Network::Private),
            ("http://localhost:3000/", Network::Local),
        ] {
            let error = served("https://exemple.test/", &server(origin, network)).err();
            assert_eq!(error.unwrap(), "Adresse du serveur invalide.", "{origin}");
        }
        let local = server("http://localhost:3000", Network::Local);
        assert!(served("http://localhost:4000/", &local).is_err());
        let (start, _) = served("http://localhost:3000/a#b", &local).unwrap();
        assert_eq!(start.as_str(), "http://localhost:3000/a");
    }

    #[test]
    fn server_addresses_come_back_to_the_site_however_they_are_written() {
        const SITE: &str = "https://exemple.test";
        let local = server("http://localhost:3000", Network::Local);
        let (_, links) = served("https://exemple.test/fr/?a=1", &local).unwrap();
        let home = |raw: &str| home(Some(&links), Url::parse(raw).unwrap()).to_string();
        let page = Url::parse(&format!("{SITE}//a%20b?b=1")).unwrap();
        assert_eq!(
            links.address(&page).unwrap().as_str(),
            "http://localhost:3000//a%20b?b=1"
        );
        for (from, to) in [
            ("http://localhost:3000/a?b=1#c", "/a?b=1#c"),
            ("https://localhost:3000/a", "/a"),
            ("http://127.0.0.1:3000/a", "/a"),
            ("http://[::1]:3000/a", "/a"),
            ("http://0.0.0.0:3000//a", "//a"),
            ("http://localhost:3000/?#", "/"),
        ] {
            assert_eq!(home(from), format!("{SITE}{to}"), "{from}");
        }
        for other in [
            "http://localhost:4000/a",
            "http://boutique.localhost:3000/a",
            "http://nom:mdp@localhost:3000/a",
            "https://exemple.test/a?",
        ] {
            assert_eq!(home(other), other);
        }
        let preview = server("https://preprod.exemple.test", Network::Public);
        let (_, links) = served(SITE, &preview).unwrap();
        let target = Url::parse("http://preprod.exemple.test/a").unwrap();
        assert_eq!(
            links.home(&target).unwrap().as_str(),
            "https://exemple.test/a"
        );
        for raw in ["http://a", " HTTPS://a", "//a", "\\\\a"] {
            assert!(written(raw), "{raw}");
        }
        for raw in ["/a", "a", "?a", "http:a", "mailto:a", "", "é"] {
            assert!(!written(raw), "{raw}");
        }
    }
}
