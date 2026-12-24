use regex::Regex;
use serde::Serialize;
use std::sync::OnceLock;

fn decode_entities(text: &str) -> String {
    let mut out = text
        .replace("&nbsp;", " ")
        .replace("&NBSP;", " ")
        .replace("&amp;", "&")
        .replace("&AMP;", "&")
        .replace("&lt;", "<")
        .replace("&LT;", "<")
        .replace("&gt;", ">")
        .replace("&GT;", ">")
        .replace("&quot;", "\"")
        .replace("&QUOT;", "\"")
        .replace("&#39;", "'");
    let numeric = Regex::new(r"&#(\d+);").unwrap();
    out = numeric
        .replace_all(&out, |caps: &regex::Captures| {
            let code: u32 = caps[1].parse().unwrap_or(0);
            char::from_u32(code).unwrap_or('\u{FFFD}').to_string()
        })
        .into_owned();
    out
}

fn heading_plain(html: &str) -> String {
    let tags = Regex::new(r"<[^>]+>").unwrap();
    let space = Regex::new(r"\s+").unwrap();
    decode_entities(&space.replace_all(&tags.replace_all(html, " "), " ").trim().to_string())
}

pub fn extract_arxiv_text(html: &str) -> String {
    let article = Regex::new(r"(?is)<article\b[^>]*>([\s\S]*?)</article>").unwrap();
    let chunk = article
        .captures(html)
        .and_then(|caps| caps.get(1).map(|m| m.as_str().to_string()))
        .unwrap_or_else(|| html.to_string());
    let script = Regex::new(r"(?is)<script\b[\s\S]*?</script>").unwrap();
    let style = Regex::new(r"(?is)<style\b[\s\S]*?</style>").unwrap();
    let math = Regex::new(r"(?is)<math\b[\s\S]*?</math>").unwrap();
    let breaks = Regex::new(r"(?i)</(p|div|h[1-6]|li|section|tr|blockquote)>").unwrap();
    let br = Regex::new(r"(?i)<br\s*/?>").unwrap();
    let tags = Regex::new(r"<[^>]+>").unwrap();
    let mut text = script.replace_all(&chunk, " ").into_owned();
    text = style.replace_all(&text, " ").into_owned();
    text = math.replace_all(&text, " ").into_owned();
    text = breaks.replace_all(&text, "\n").into_owned();
    text = br.replace_all(&text, "\n").into_owned();
    text = tags.replace_all(&text, " ").into_owned();
    let decoded = decode_entities(&text);
    let trail = Regex::new(r"[ \t]+\n").unwrap();
    let many = Regex::new(r"\n{3,}").unwrap();
    let spaces = Regex::new(r"[ \t]{2,}").unwrap();
    spaces
        .replace_all(
            &many.replace_all(&trail.replace_all(&decoded, "\n"), "\n\n"),
            " ",
        )
        .trim()
        .to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct Heading {
    pub level: u32,
    pub text: String,
}

pub fn extract_arxiv_headings(html: &str) -> Vec<Heading> {
    let article = Regex::new(r"(?is)<article\b[^>]*>([\s\S]*?)</article>").unwrap();
    let chunk = article
        .captures(html)
        .and_then(|caps| caps.get(1).map(|m| m.as_str().to_string()))
        .unwrap_or_else(|| html.to_string());
    let script = Regex::new(r"(?is)<script\b[\s\S]*?</script>").unwrap();
    let style = Regex::new(r"(?is)<style\b[\s\S]*?</style>").unwrap();
    let math = Regex::new(r"(?is)<math\b[\s\S]*?</math>").unwrap();
    let mut cleaned = script.replace_all(&chunk, " ").into_owned();
    cleaned = style.replace_all(&cleaned, " ").into_owned();
    cleaned = math.replace_all(&cleaned, " ").into_owned();
    let pattern = Regex::new(r"(?is)<h([1-6])\b[^>]*>([\s\S]*?)</h[1-6]>").unwrap();
    let mut headings = Vec::new();
    for caps in pattern.captures_iter(&cleaned) {
        let text = heading_plain(&caps[2]);
        if text.is_empty() {
            continue;
        }
        headings.push(Heading {
            level: caps[1].parse().unwrap_or(0),
            text,
        });
    }
    headings
}

pub fn parse_arxiv_id(input: &str) -> String {
    static NEW: OnceLock<Regex> = OnceLock::new();
    static OLD: OnceLock<Regex> = OnceLock::new();
    let text = input.trim();
    let modern = NEW.get_or_init(|| {
        Regex::new(r"(?i)(?:arxiv\.org/(?:abs|pdf|html)/)?(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?").unwrap()
    });
    if let Some(caps) = modern.captures(text) {
        return caps[1].to_string();
    }
    let legacy = OLD.get_or_init(|| {
        Regex::new(r"(?i)(?:arxiv\.org/(?:abs|pdf|html)/)?([a-z\-]+/\d{7})(?:v\d+)?(?:\.pdf)?").unwrap()
    });
    legacy
        .captures(text)
        .map(|caps| caps[1].to_string())
        .unwrap_or_default()
}
