//! WKWebView test builds only. No DNS or socket can be opened by this transport.
use crate::{Job, Result};
use serde_json::Value;
use sillage_core::{
    crawl,
    http::{Error, Reply},
};
use std::path::Path;
use std::time::Duration;

pub fn scan(path: &Path, args: Option<&Value>, job: &Job) -> Result<Value> {
    crawl::simulate(
        Some(path),
        args,
        &|| job.cancelled(),
        &mut |n, url| job.update(n, url),
        &mut |url, _| {
            if url.host_str() == Some("pause.test") && url.path() == "/second" {
                for _ in 0..60 {
                    if job.cancelled() {
                        return Err(Error::Cancelled);
                    }
                    std::thread::sleep(Duration::from_millis(25))
                }
            }
            let mut reply = Reply {
                status: 404,
                ..Default::default()
            };
            if !matches!(url.path(), "/robots.txt" | "/missing" | "/photo.jpg") {
                reply.status = 200;
                reply
                    .headers
                    .insert("content-type".into(), "text/html".into());
                let mut html = "<title>Page</title><p>Même article</p>".to_owned();
                if url.path() == "/" {
                    html.push_str(
                        r#"<a href="/second"></a><a href="/missing"></a><img src="/photo.jpg" alt="">"#,
                    );
                }
                reply.body = html.into_bytes();
            }
            Ok(reply)
        },
    )
}
