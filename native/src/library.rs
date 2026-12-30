use crate::arxiv::{extract_arxiv_headings, extract_arxiv_text, parse_arxiv_id};
use crate::speech_skip::{strip_front_matter_html, strip_trailing_html, strip_trailing_speech_text};
use chrono::Utc;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub struct Library {
    dir: PathBuf,
}

impl Library {
    pub fn new(user_data: &Path) -> Self {
        let dir = user_data.join("library");
        let _ = fs::create_dir_all(&dir);
        Self { dir }
    }

    fn index_path(&self) -> PathBuf {
        self.dir.join("index.json")
    }

    fn paper_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.pdf"))
    }

    fn text_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.txt"))
    }

    fn html_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.html"))
    }

    fn inside(&self, path: &Path) -> bool {
        let root = fs::canonicalize(&self.dir).unwrap_or_else(|_| self.dir.clone());
        let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        resolved.starts_with(&root)
    }

    pub fn read_index(&self) -> Vec<Value> {
        let _ = fs::create_dir_all(&self.dir);
        let Ok(raw) = fs::read_to_string(self.index_path()) else {
            return Vec::new();
        };
        let parsed: Value = serde_json::from_str(&raw).unwrap_or(json!({}));
        parsed
            .get("papers")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|paper| paper.get("id").and_then(|v| v.as_str()).is_some() && paper.get("title").and_then(|v| v.as_str()).is_some())
            .collect()
    }

    fn write_index(&self, papers: &[Value]) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|error| error.to_string())?;
        let temp = self.dir.join("index.json.tmp");
        fs::write(&temp, serde_json::to_vec_pretty(&json!({ "papers": papers })).unwrap_or_default()).map_err(|error| error.to_string())?;
        fs::rename(temp, self.index_path()).map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn public_paper(paper: &Value) -> Value {
        json!({
            "id": paper.get("id").and_then(|v| v.as_str()).unwrap_or(""),
            "title": paper.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            "originalName": paper.get("originalName").and_then(|v| v.as_str()).unwrap_or(""),
            "importedAt": paper.get("importedAt").and_then(|v| v.as_str()).unwrap_or(""),
            "arxivId": paper.get("arxivId").and_then(|v| v.as_str()).unwrap_or(""),
            "hasArxivText": paper.get("hasArxivText").and_then(|v| v.as_bool()).unwrap_or(false),
        })
    }

    pub fn list(&self) -> Vec<Value> {
        self.read_index().iter().map(Self::public_paper).collect()
    }

    pub fn import_pdf_buffer(&self, original_name: &str, buffer: &[u8]) -> Result<Value, String> {
        let name = Path::new(original_name)
            .file_name()
            .and_then(|v| v.to_str())
            .unwrap_or(original_name);
        if !name.to_lowercase().ends_with(".pdf") {
            return Err("Only PDF files can be imported.".into());
        }
        if buffer.len() < 5 || &buffer[..5] != b"%PDF-" {
            return Err("The selected file is not a valid PDF.".into());
        }
        let title = Path::new(name)
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or("Untitled")
            .trim();
        let paper = json!({
            "id": Uuid::new_v4().to_string(),
            "title": if title.is_empty() { "Untitled" } else { title },
            "originalName": name,
            "importedAt": Utc::now().to_rfc3339(),
        });
        let id = paper["id"].as_str().unwrap();
        let destination = self.paper_path(id);
        fs::create_dir_all(&self.dir).map_err(|error| error.to_string())?;
        fs::write(&destination, buffer).map_err(|error| error.to_string())?;
        let mut papers = self.read_index();
        papers.push(paper.clone());
        self.write_index(&papers)?;
        Ok(Self::public_paper(&paper))
    }

    pub fn import_pdf_path(&self, file_path: &str) -> Result<Value, String> {
        let path = PathBuf::from(file_path);
        let name = path.file_name().and_then(|v| v.to_str()).unwrap_or(file_path);
        let buffer = fs::read(&path).map_err(|error| error.to_string())?;
        self.import_pdf_buffer(name, &buffer)
    }

    pub fn find(&self, id: &str) -> Option<Value> {
        self.read_index().into_iter().find(|paper| paper.get("id").and_then(|v| v.as_str()) == Some(id))
    }

    pub fn read_pdf(&self, id: &str) -> Result<Vec<u8>, String> {
        let paper = self.find(id).ok_or_else(|| "Paper not found.".to_string())?;
        let path = self.paper_path(paper["id"].as_str().unwrap_or(""));
        if !path.is_file() {
            return Err("Paper file is missing.".into());
        }
        fs::read(path).map_err(|_| "Paper file is missing.".to_string())
    }

    pub async fn import_arxiv(&self, raw_id: &str) -> Result<Value, String> {
        let arxiv_id = parse_arxiv_id(raw_id);
        if arxiv_id.is_empty() {
            return Err("Enter an arXiv id or URL.".into());
        }
        let pdf = fetch_bytes(&format!("https://arxiv.org/pdf/{arxiv_id}.pdf")).await?;
        let paper = self.import_pdf_buffer(&format!("{}.pdf", arxiv_id.replace('/', "-")), &pdf)?;
        let mut has_text = false;
        if let Ok(html_bytes) = fetch_bytes(&format!("https://arxiv.org/html/{arxiv_id}")).await {
            let html = String::from_utf8_lossy(&html_bytes).into_owned();
            let text = extract_arxiv_text(&html);
            if text.len() > 40 {
                let id = paper["id"].as_str().unwrap_or("");
                let _ = fs::write(self.text_path(id), text);
                let _ = fs::write(self.html_path(id), html);
                has_text = true;
            }
        }
        let mut papers = self.read_index();
        if let Some(stored) = papers.iter_mut().find(|entry| entry.get("id") == paper.get("id")) {
            stored["arxivId"] = json!(arxiv_id);
            stored["hasArxivText"] = json!(has_text);
            if stored.get("title").and_then(|v| v.as_str()) == Some(&arxiv_id.replace('/', "-")) || stored.get("title").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
                stored["title"] = json!(arxiv_id);
            }
            let public = Self::public_paper(stored);
            self.write_index(&papers)?;
            return Ok(public);
        }
        Ok(paper)
    }

    pub fn read_tts_text(&self, id: &str) -> String {
        let Some(paper) = self.find(id) else {
            return String::new();
        };
        if paper.get("hasArxivText").and_then(|v| v.as_bool()) != Some(true) {
            return String::new();
        }
        // Old plain-text caches stripped inline equations. Recover them offline.
        if let Ok(html) = fs::read_to_string(self.html_path(id)) {
            if html.contains("<math") {
                return strip_trailing_speech_text(&extract_arxiv_text(&html));
            }
        }
        let path = self.text_path(paper["id"].as_str().unwrap_or(""));
        if !path.is_file() {
            return String::new();
        }
        let text = fs::read_to_string(path).unwrap_or_default();
        strip_trailing_speech_text(&text)
    }

    pub async fn read_tts_headings(&self, id: &str) -> Vec<Value> {
        let Some(paper) = self.find(id) else {
            return Vec::new();
        };
        let has_text = paper.get("hasArxivText").and_then(|v| v.as_bool()).unwrap_or(false);
        let arxiv_id = paper.get("arxivId").and_then(|v| v.as_str()).unwrap_or("");
        if !has_text && arxiv_id.is_empty() {
            return Vec::new();
        }
        let html = self.arxiv_html(&paper).await;
        if html.is_empty() {
            return Vec::new();
        }
        extract_arxiv_headings(&strip_front_matter_html(&strip_trailing_html(&html)))
            .into_iter()
            .map(|heading| json!({ "level": heading.level, "text": heading.text }))
            .collect()
    }

    async fn arxiv_html(&self, paper: &Value) -> String {
        let id = paper.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let path = self.html_path(id);
        if path.is_file() {
            return fs::read_to_string(path).unwrap_or_default();
        }
        let arxiv_id = paper.get("arxivId").and_then(|v| v.as_str()).unwrap_or("");
        if arxiv_id.is_empty() {
            return String::new();
        }
        match fetch_bytes(&format!("https://arxiv.org/html/{arxiv_id}")).await {
            Ok(bytes) => {
                let html = String::from_utf8_lossy(&bytes).into_owned();
                if html.len() > 40 {
                    let _ = fs::write(path, &html);
                }
                html
            }
            Err(_) => String::new(),
        }
    }
}

pub async fn fetch_bytes(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .user_agent("PaperReader/0.1")
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client.get(url).send().await.map_err(|_| format!("Could not fetch {url}"))?;
    if !response.status().is_success() {
        return Err(format!("Could not fetch {url}"));
    }
    response.bytes().await.map(|bytes| bytes.to_vec()).map_err(|error| error.to_string())
}

pub async fn preview_link(raw_url: &str) -> Value {
    let parsed = match url::Url::parse(raw_url) {
        Ok(url) => url,
        Err(_) => return json!({ "ok": false, "error": "That link could not be read." }),
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return json!({ "ok": false, "error": "Only web links can be summarized." });
    }
    let client = match reqwest::Client::builder().user_agent("PaperReader/0.1").timeout(std::time::Duration::from_secs(8)).build() {
        Ok(client) => client,
        Err(_) => return json!({ "ok": false, "error": "The linked page could not be opened." }),
    };
    let response = match client.get(parsed.as_str()).header("Accept", "text/html,application/xhtml+xml").send().await {
        Ok(response) if response.status().is_success() => response,
        _ => return json!({ "ok": false, "error": "The linked page could not be opened." }),
    };
    let html = response.text().await.unwrap_or_default();
    summarize_html(&html.chars().take(200000).collect::<String>(), parsed.as_str())
}

fn summarize_html(html: &str, url: &str) -> Value {
    let title = regex::Regex::new(r"(?is)<title\b[^>]*>([\s\S]*?)</title>")
        .ok()
        .and_then(|re| re.captures(html).map(|caps| strip_html(&caps[1])))
        .unwrap_or_default();
    let desc = regex::Regex::new(r#"(?is)<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["']"#)
        .ok()
        .and_then(|re| re.captures(html).map(|caps| caps[1].to_string()))
        .or_else(|| {
            regex::Regex::new(r#"(?is)<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["']"#)
                .ok()
                .and_then(|re| re.captures(html).map(|caps| caps[1].to_string()))
        })
        .unwrap_or_default();
    let abstract_html = regex::Regex::new(r#"(?is)<blockquote\b[^>]*class=["'][^"']*abstract[^"']*["'][^>]*>([\s\S]*?)</blockquote>"#)
        .ok()
        .and_then(|re| re.captures(html).map(|caps| caps[1].to_string()))
        .or_else(|| {
            regex::Regex::new(r#"(?is)<div\b[^>]*class=["'][^"']*abstract[^"']*["'][^>]*>([\s\S]*?)</div>"#)
                .ok()
                .and_then(|re| re.captures(html).map(|caps| caps[1].to_string()))
        })
        .unwrap_or_default();
    let summary = clip_summary(&strip_html(if abstract_html.is_empty() { &desc } else { &abstract_html }), 280);
    if title.is_empty() && summary.is_empty() {
        return json!({ "ok": false, "error": "No summary could be formed from the page.", "url": url });
    }
    json!({ "ok": true, "url": url, "title": title, "summary": summary })
}

fn strip_html(value: &str) -> String {
    let script = regex::Regex::new(r"(?is)<script\b[\s\S]*?</script>").unwrap();
    let style = regex::Regex::new(r"(?is)<style\b[\s\S]*?</style>").unwrap();
    let tags = regex::Regex::new(r"<[^>]+>").unwrap();
    let without_script = script.replace_all(value, " ").into_owned();
    let without_style = style.replace_all(&without_script, " ").into_owned();
    let text = tags.replace_all(&without_style, " ").into_owned();
    text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn clip_summary(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let clipped = &text[..max];
    match clipped.rfind(char::is_whitespace) {
        Some(index) => format!("{}…", &clipped[..index]),
        None => format!("{clipped}…"),
    }
}

// silence unused helper in case canonicalize path checks are tightened later
#[allow(dead_code)]
fn _inside(library: &Library, path: &Path) -> bool {
    library.inside(path)
}
