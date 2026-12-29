//! In-process queue. The JSON adapter remains for comparison with the first hybrid release.
use crate::scope::Folders;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use url::{Origin, Url};

const MAX_URLS: usize = 10_000;
const MAX_LINKS_PER_PAGE: usize = 1_000;
const INVALID: &str = "File de crawl invalide ou désynchronisée.";

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Job {
    pub url: String,
    pub depth: usize,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Init {
        seed: String,
        limit: usize,
        queue: Vec<Job>,
        done: usize,
        spent: usize,
        sitemap: bool,
    },
    Page {
        url: String,
        links: Vec<String>,
        redirect: String,
    },
    Sitemap {
        urls: Vec<String>,
    },
}

#[derive(Default)]
pub struct Frontier(Option<State>);

pub(crate) struct State {
    origin: Origin,
    pending: VecDeque<Job>,
    known: HashSet<String>,
    limit: usize,
    remaining: usize,
    sitemap: bool,
    folders: Folders,
    /// Une liste d’URL dit déjà ce qu’il faut lire. Aucun lien n’est suivi.
    listed: bool,
    /// Page de départ, ou celle où elle redirige. Elle est lue même hors des dossiers à explorer.
    entry: String,
}

// Resolve relative URLs and strip fragments before enqueueing. Never switch to a
// different spelling between the queue, the checkpoint and the HTTP request.
pub(crate) fn canonical_origin(value: &str) -> Option<Origin> {
    if value.len() > 4096 {
        return None;
    }
    let url = Url::parse(value).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.as_str() != value
    {
        return None;
    }
    Some(url.origin())
}

impl State {
    pub fn restore(
        seed: String,
        limit: usize,
        queue: Vec<Job>,
        done: usize,
        spent: usize,
        sitemap: bool,
    ) -> Result<Self, String> {
        if !(1..=MAX_URLS).contains(&limit)
            || queue.len() > limit
            || done > queue.len()
            || queue.first().map(|job| &job.url) != Some(&seed)
            || spent > done * MAX_LINKS_PER_PAGE
        {
            return Err(INVALID.into());
        }
        let origin = canonical_origin(&seed).ok_or(INVALID)?;
        let mut known = HashSet::with_capacity(queue.len());
        for (index, job) in queue.iter().enumerate() {
            if job.depth > index
                || canonical_origin(&job.url).as_ref() != Some(&origin)
                || !known.insert(job.url.clone())
            {
                return Err(INVALID.into());
            }
        }
        let budget = (limit * 100).clamp(10_000, 100_000);
        Ok(Self {
            origin,
            pending: queue.into_iter().skip(done).collect(),
            known,
            limit,
            remaining: budget.checked_sub(spent).ok_or(INVALID)?,
            sitemap,
            folders: Folders::default(),
            listed: false,
            entry: seed,
        })
    }

    /// Ne garder que les adresses choisies par la personne.
    pub fn choose(mut self, folders: Folders, listed: bool) -> Self {
        (self.folders, self.listed) = (folders, listed);
        self
    }

    /// Beaucoup d’accueils redirigent vers une langue. Cette page reste le départ de la visite.
    pub fn arrive(&mut self, url: &str, redirect: &str) -> bool {
        let moved = url == self.entry && !redirect.is_empty();
        if moved {
            self.entry = redirect.to_owned();
        }
        moved
    }

    pub fn next(&self) -> Option<&Job> {
        self.pending.front()
    }

    pub fn remaining(&self) -> usize {
        self.remaining
    }

    pub fn added(&self, count: usize) -> impl Iterator<Item = &Job> {
        self.pending.range(self.pending.len() - count..)
    }

    fn discover<'a>(
        &mut self,
        urls: impl Iterator<Item = &'a str>,
        depth: usize,
        entry: bool,
    ) -> Step {
        let mut added = Vec::new();
        let mut limited = false;
        for (index, url) in urls.enumerate() {
            if self.known.contains(url)
                || canonical_origin(url).as_ref() != Some(&self.origin)
                || !self.folders.keep(url, entry)
            {
                continue;
            }
            if self.known.len() == self.limit {
                limited = true;
                break;
            }
            self.known.insert(url.to_owned());
            self.pending.push_back(Job {
                url: url.to_owned(),
                depth,
            });
            added.push(index);
        }
        Step { added, limited }
    }

    pub fn page<'a>(
        &mut self,
        url: &str,
        links: impl ExactSizeIterator<Item = &'a str>,
        redirect: &str,
    ) -> Result<Step, String> {
        let job = self.pending.front().ok_or(INVALID)?;
        if job.url != url || links.len() > MAX_LINKS_PER_PAGE {
            return Err(INVALID.into());
        }
        let depth = job.depth + 1;
        self.pending.pop_front();
        let keep = links.len().min(self.remaining);
        self.remaining -= keep;
        let entry = self.arrive(url, redirect);
        Ok(if !redirect.is_empty() {
            self.discover(std::iter::once(redirect), depth, entry)
        } else if self.listed {
            Step::default()
        } else {
            self.discover(links.take(keep), depth, false)
        })
    }

    pub fn sitemap<'a>(
        &mut self,
        urls: impl ExactSizeIterator<Item = &'a str>,
    ) -> Result<Step, String> {
        if !self.pending.is_empty() || !self.sitemap || urls.len() > MAX_URLS {
            return Err(INVALID.into());
        }
        self.sitemap = false;
        // Avec une liste, le sitemap sert seulement aux contrôles.
        Ok(if self.listed {
            Step::default()
        } else {
            self.discover(urls, 0, false)
        })
    }
}

#[derive(Default)]
pub(crate) struct Step {
    pub added: Vec<usize>,
    pub limited: bool,
}

impl Step {
    fn reply(self, state: &State, keep: usize) -> Value {
        json!({"added":self.added, "next":state.next(), "keep":keep, "limited":self.limited})
    }
}

impl Frontier {
    pub fn handle(&mut self, request: Value) -> Result<Value, String> {
        let request: Request = serde_json::from_value(request).map_err(|_| INVALID)?;
        match request {
            Request::Init {
                seed,
                limit,
                queue,
                done,
                spent,
                sitemap,
            } => {
                let state = State::restore(seed, limit, queue, done, spent, sitemap)?;
                let reply = json!({"next":state.pending.front()});
                self.0 = Some(state);
                Ok(reply)
            }
            Request::Page {
                url,
                links,
                redirect,
            } => {
                let state = self.0.as_mut().ok_or(INVALID)?;
                let keep = links.len().min(state.remaining());
                let step = state.page(&url, links.iter().map(String::as_str), &redirect)?;
                Ok(step.reply(state, keep))
            }
            Request::Sitemap { urls } => {
                let state = self.0.as_mut().ok_or(INVALID)?;
                Ok(state
                    .sitemap(urls.iter().map(String::as_str))?
                    .reply(state, 0))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOT: &str = "https://exemple.test/";
    const A: &str = "https://exemple.test/a";
    const B: &str = "https://exemple.test/b";
    const C: &str = "https://exemple.test/c";

    fn init(limit: usize) -> Value {
        json!({
            "op":"init", "seed":ROOT, "limit":limit, "queue":[job(ROOT,0)],
            "done":0, "spent":0, "sitemap":true
        })
    }

    fn job(url: &str, depth: usize) -> Value {
        json!({"url":url,"depth":depth})
    }

    fn page(url: &str, links: &[&str], redirect: &str) -> Value {
        json!({"op":"page","url":url,"links":links,"redirect":redirect})
    }

    #[test]
    fn breadth_first_redirect_loop_then_sitemap() {
        let mut f = Frontier::default();
        let xml = json!({"op":"sitemap", "urls":[A,ROOT,"https://exemple.test/extra"]});
        assert_eq!(f.handle(init(10)).unwrap()["next"], job(ROOT, 0));
        assert!(f.handle(xml.clone()).is_err());
        let first = f.handle(page(ROOT, &[A, B, ROOT, A], "")).unwrap();
        assert_eq!(first["added"], json!([0, 1]));
        assert_eq!(first["next"], job(A, 1));
        assert!(f.handle(page(B, &[], "")).is_err());
        assert_eq!(f.handle(page(A, &[], C)).unwrap()["next"], job(B, 1));
        assert_eq!(f.handle(page(B, &[C], "")).unwrap()["next"], job(C, 2));
        assert!(f.handle(page(C, &[], A)).unwrap()["next"].is_null());
        let extra = f.handle(xml.clone()).unwrap();
        assert_eq!(extra["added"], json!([2]));
        assert_eq!(extra["next"], job("https://exemple.test/extra", 0));
        f.handle(page("https://exemple.test/extra", &[], ""))
            .unwrap();
        assert!(f.handle(xml).is_err());
    }

    #[test]
    fn canonical_same_origin_jobs_only() {
        let mut f = Frontier::default();
        f.handle(init(2)).unwrap();
        let ignored = [
            "http://exemple.test/a",
            "https://example.test/",
            "https://exemple.test:444/",
            "https://user@exemple.test/",
            "https://exemple.test/../a",
            "https://exemple.test/a#title",
            "javascript:alert(1)",
            A,
        ];
        let first = f.handle(page(ROOT, &ignored, "")).unwrap();
        assert_eq!(first["added"], json!([7]));
        assert_eq!(first["limited"], false);
        let last = f.handle(page(A, &[], "https://autre.test/")).unwrap();
        assert_eq!(last["limited"], false);
        assert!(last["next"].is_null());
    }

    #[test]
    fn limit_requires_a_distinct_extra_target() {
        let mut f = Frontier::default();
        f.handle(init(2)).unwrap();
        let full = f.handle(page(ROOT, &[A, A], "")).unwrap();
        assert_eq!(full["limited"], false);
        let over = f.handle(page(A, &[A, ROOT, B], "")).unwrap();
        assert_eq!(over["limited"], true);
        assert_eq!(over["keep"], 3);
        assert!(over["next"].is_null());
    }

    #[test]
    fn resume_preserves_visited_urls_and_remaining_link_budget() {
        let mut f = Frontier::default();
        let mut req = init(20);
        let mut queue = vec![job(ROOT, 0)];
        for n in 1..10 {
            queue.push(job(&format!("{ROOT}{n}"), 1));
        }
        queue.push(job(A, 1));
        req["queue"] = json!(queue);
        req["done"] = json!(10);
        req["spent"] = json!(9998);
        req["sitemap"] = json!(false);
        assert_eq!(f.handle(req).unwrap()["next"], job(A, 1));
        let last = f.handle(page(A, &[ROOT, B, C], "")).unwrap();
        assert_eq!(last["keep"], 2);
        assert_eq!(last["added"], json!([1]));
        assert_eq!(last["next"], job(B, 2));
        let end = f.handle(page(B, &[C], "")).unwrap();
        assert_eq!(end["keep"], 0);
        assert!(end["next"].is_null());
        assert!(f.handle(json!({"op":"sitemap","urls":[C]})).is_err());
    }

    #[test]
    fn malformed_resume_never_creates_work() {
        let mut f = Frontier::default();
        assert!(f.handle(init(0)).is_err());
        assert!(f.handle(init(MAX_URLS + 1)).is_err());
        for bad in [job(ROOT, 1), job("https://outside.test/", 0), job(A, 2)] {
            let mut req = init(5);
            req["queue"] = json!([job(ROOT, 0), bad]);
            assert!(f.handle(req).is_err());
        }
        let mut req = init(5);
        req["done"] = json!(2);
        assert!(f.handle(req).is_err());
        assert!(f.handle(page(ROOT, &[], "")).is_err());
    }
}
