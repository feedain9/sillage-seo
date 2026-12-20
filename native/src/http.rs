//! Single-origin HTTP transport. The crawler owns robots, pacing and redirects.
use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    header::{HeaderMap, ACCEPT_ENCODING},
    Client, ClientBuilder,
};
use std::collections::BTreeMap;
use std::error::Error as _;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;
use tokio::runtime::{Builder, Runtime};
use url::{Host, Origin, Url};

const DEADLINE: Duration = Duration::from_secs(12);
const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_URL: usize = 4096;
const INVALID: &str = "Une URL HTTP ou HTTPS sans identifiants est requise.";
const PRIVATE: &str = "Seules les adresses publiques sont autorisées.";

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Kind {
    Html,
    Resource,
    Sitemap,
}

#[derive(Default, Clone, Debug)]
pub struct Reply {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    Fetch,
    Tls,
    Body,
    Cancelled,
}

// Match the special ranges excluded by ipaddr.js in src/crawler.ts.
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

fn validate_url(url: &Url) -> Result<(), &'static str> {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.as_str().len() > MAX_URL
    {
        return Err(INVALID);
    }
    // Literal IPs bypass the connector's DNS resolver.
    let allowed = match url.host().ok_or(INVALID)? {
        Host::Ipv4(ip) => public_ip(ip.into()),
        Host::Ipv6(ip) => public_ip(ip.into()),
        Host::Domain(domain) => {
            let host = domain.strip_suffix('.').unwrap_or(domain);
            host.contains('.')
                && !host.split('.').any(str::is_empty)
                && host != "home.arpa"
                && ![".localhost", ".local", ".internal", ".lan", ".home.arpa"]
                    .iter()
                    .any(|suffix| host.ends_with(suffix))
        }
    };
    allowed.then_some(()).ok_or(PRIVATE)
}

pub fn start_url(seed: &str) -> Result<Url, String> {
    if seed.encode_utf16().take(MAX_URL + 1).count() > MAX_URL {
        return Err(INVALID.into());
    }
    let mut url = Url::parse(seed).map_err(|_| INVALID)?;
    url.set_fragment(None);
    validate_url(&url)?;
    Ok(url)
}

fn checked_addresses(records: Vec<SocketAddr>) -> io::Result<Addrs> {
    if records.is_empty()
        || records.iter().any(|address| {
            !public_ip(address.ip()) || matches!(address, SocketAddr::V6(v6) if v6.scope_id() != 0)
        })
    {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, PRIVATE));
    }
    Ok(Box::new(records.into_iter()))
}

struct PublicDns;

impl Resolve for PublicDns {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            // Validate the entire answer before returning any address. The connector
            // dials these exact sockets, keeping the hostname for Host and TLS.
            let records = tokio::net::lookup_host((name.as_str(), 0)).await?;
            Ok(checked_addresses(records.collect())?)
        })
    }
}

fn client_builder() -> ClientBuilder {
    Client::builder()
        .use_native_tls()
        .no_proxy()
        .dns_resolver2(PublicDns)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .pool_max_idle_per_host(0)
        .http1_only()
        .user_agent("SillageBot/0.4")
        // Read wire bytes under the same limit even if a different crate
        // enables automatic decompression via Cargo feature unification.
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
}

fn transport_error(error: reqwest::Error) -> Error {
    let mut cause = error.source();
    while let Some(err) = cause {
        if err.is::<native_tls::Error>() {
            return Error::Tls;
        }
        // std::io::Error::source skips the wrapped error itself.
        cause = match err.downcast_ref::<io::Error>().and_then(io::Error::get_ref) {
            Some(inner) => Some(inner),
            None => err.source(),
        };
    }
    Error::Fetch
}

fn header(headers: &HeaderMap, name: &str) -> String {
    let mut values = headers
        .get_all(name)
        .iter()
        .map(|value| String::from_utf8_lossy(value.as_bytes()));
    match name {
        "x-robots-tag" | "content-encoding" => values.collect::<Vec<_>>().join(", "),
        _ => values.next().unwrap_or_default().into_owned(),
    }
}

async fn fetch(client: &Client, url: &Url, kind: Kind) -> Result<Reply, Error> {
    let zipped_file = url.path().to_ascii_lowercase().ends_with(".gz");
    let accept = if kind == Kind::Sitemap && !zipped_file {
        "gzip, identity"
    } else {
        "identity"
    };
    let mut response = client
        .get(url.clone())
        .header(ACCEPT_ENCODING, accept)
        .send()
        .await
        .map_err(transport_error)?;
    let mut reply = Reply {
        status: response.status().as_u16(),
        headers: ["content-type", "location", "x-robots-tag"]
            .map(|name| (name.to_owned(), header(response.headers(), name)))
            .into(),
        body: Vec::new(),
    };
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
        || (kind == Kind::Sitemap && value.eq_ignore_ascii_case("gzip")))
    {
        return Err(Error::Body);
    }
    if !value.is_empty() {
        reply.headers.insert("content-encoding".into(), encoding);
    }
    // No decompression here. The sitemap reader enforces its own decoded limit.
    if response
        .content_length()
        .is_some_and(|size| size > MAX_BYTES as u64)
    {
        return Err(Error::Body);
    }
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if chunk.len() > MAX_BYTES - reply.body.len() {
            return Err(Error::Body);
        }
        reply.body.extend_from_slice(&chunk);
    }
    Ok(reply)
}

pub struct Http {
    origin: Origin,
    client: Client,
    runtime: Option<Runtime>,
}

impl Http {
    pub fn new(origin: Origin) -> Result<Self, String> {
        Self::build(origin, client_builder())
    }

    fn build(origin: Origin, builder: ClientBuilder) -> Result<Self, String> {
        let runtime = Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "Impossible d’initialiser le réseau.")?;
        let client = builder
            .build()
            .map_err(|_| "Impossible d’initialiser le client HTTPS.")?;
        Ok(Self {
            origin,
            client,
            runtime: Some(runtime),
        })
    }

    pub fn get(&self, url: &Url, kind: Kind, cancelled: &dyn Fn() -> bool) -> Result<Reply, Error> {
        self.get_with_deadline(url, kind, cancelled, DEADLINE)
    }

    fn get_with_deadline(
        &self,
        url: &Url,
        kind: Kind,
        cancelled: &dyn Fn() -> bool,
        deadline: Duration,
    ) -> Result<Reply, Error> {
        if url.origin() != self.origin || validate_url(url).is_err() {
            return Err(Error::Fetch);
        }
        let runtime = self.runtime.as_ref().ok_or(Error::Fetch)?;
        runtime.block_on(async {
            let stop = async {
                while !cancelled() {
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            };
            tokio::select! {
                biased;
                _ = stop => Err(Error::Cancelled),
                _ = tokio::time::sleep(deadline) => Err(Error::Fetch),
                result = fetch(&self.client, url, kind) => result,
            }
        })
    }
}

impl Drop for Http {
    fn drop(&mut self) {
        // Do not wait for an outstanding OS getaddrinfo call after cancellation.
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread;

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
        assert_eq!(
            checked_addresses(valid.clone())
                .unwrap()
                .collect::<Vec<_>>(),
            valid
        );
        assert!(checked_addresses(vec![]).is_err());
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
            assert!(checked_addresses(records).is_err(), "{ip}");
        }
    }

    #[test]
    fn rejects_scope_changes_even_with_an_existing_client() {
        let client = Http::new(start_url("https://exemple.test").unwrap().origin()).unwrap();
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
        let builder = client_builder().resolve("fixture.test", listener.local_addr().unwrap());
        let url = start_url(path).unwrap();
        let client = Http::build(url.origin(), builder).unwrap();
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
            "200 OK\r\nContent-Type: Text/HTML; charset=utf-8\r\nX-Robots-Tag: noindex\r\nX-Robots-Tag: follow\r\nSet-Cookie: session=test",
            b"<title>Orme</title>".to_vec(),
        );
        let response = response.unwrap();
        assert!(request.starts_with("get /page?q=1 http/1.1"));
        assert!(request.contains("host: fixture.test"));
        assert!(request.contains("user-agent: sillagebot/0.4"));
        assert!(request.contains("accept-encoding: identity"));
        assert!(!request.contains("cookie:") && !request.contains("authorization:"));
        assert_eq!(response.headers["x-robots-tag"], "noindex, follow");
        assert!(!response.headers.contains_key("set-cookie"));
        assert_eq!(response.body, b"<title>Orme</title>");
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
    fn only_sitemaps_accept_a_single_gzip_layer_on_the_wire() {
        let header = "200 OK\r\nContent-Type: text/html\r\nContent-Encoding: gzip";
        let bytes = vec![0x1f, 0x8b, 0x08, 0x00];
        for kind in [Kind::Html, Kind::Resource] {
            assert_eq!(
                exchange("doc", kind, header, bytes.clone()).0.unwrap_err(),
                Error::Body
            );
        }
        for (path, accept) in [
            ("plan.xml", "gzip, identity"),
            ("plan.xml.GZ?v=2", "identity"),
        ] {
            let (response, request) = exchange(path, Kind::Sitemap, header, bytes.clone());
            assert!(request.contains(&format!("accept-encoding: {accept}")));
            let response = response.unwrap();
            assert_eq!(response.headers["content-encoding"], "gzip");
            assert_eq!(response.body, bytes);
        }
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
            Error::Body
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
            Error::Body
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
            None,
            Some(&args),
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
            let (listener, client, url) = local("http://fixture.test/wait");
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
            let result = client.get_with_deadline(
                &url,
                Kind::Html,
                &|| cancel && pending.try_recv().is_ok(),
                if cancel {
                    Duration::from_secs(3)
                } else {
                    Duration::from_millis(500)
                },
            );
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
