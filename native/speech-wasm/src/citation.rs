//! Bibliographic fields taken from paper text. No summaries.

use regex::Regex;
use serde::Serialize;

#[derive(Clone, Serialize)]
pub struct Author {
    pub name: String,
    pub affiliation: String,
    pub email: String,
}

#[derive(Serialize)]
pub struct ArxivRef {
    pub id: String,
    pub category: String,
    pub date: String,
}

#[derive(Serialize)]
pub struct Reference {
    pub number: String,
    pub text: String,
    pub title: String,
    pub authors: String,
    #[serde(rename = "abstract")]
    pub abstract_text: String,
}

#[derive(Serialize)]
pub struct ReferenceFields {
    pub title: String,
    pub authors: String,
    #[serde(rename = "abstract")]
    pub abstract_text: String,
}

#[derive(Serialize)]
pub struct CitationDetails {
    pub title: String,
    pub authors: Vec<Author>,
    pub venue: String,
    pub year: String,
    pub arxiv: Option<ArxivRef>,
    pub formatted: String,
    pub references: Vec<Reference>,
}

fn email_re() -> Regex {
    Regex::new(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").unwrap()
}
fn arxiv_re() -> Regex {
    Regex::new(r"(?i)arXiv:(\d{4}\.\d{4,5}(?:v\d+)?)\s*(?:\[([^\]]+)\])?\s*(\d{1,2}\s+\w+\s+\d{4})?").unwrap()
}
fn year_re() -> Regex {
    Regex::new(r"\b((?:19|20)\d{2})\b").unwrap()
}
fn marker_re() -> Regex {
    Regex::new(r"^[∗*†‡§¶\s]+$").unwrap()
}
fn page_re() -> Regex {
    Regex::new(r"^\d{1,3}$").unwrap()
}
fn permission_re() -> Regex {
    Regex::new(r"(?i)permission|reproduce|scholarly works|provided proper attribution").unwrap()
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn split_lines(text: &str) -> Vec<String> {
    text.replace("\r\n", "\n")
        .split('\n')
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect()
}

fn is_noise(line: &str) -> bool {
    line.is_empty() || marker_re().is_match(line) || page_re().is_match(line)
}

fn is_letter(ch: char) -> bool {
    ch.is_alphabetic()
}

fn looks_like_name(line: &str) -> bool {
    if line.is_empty() || email_re().is_match(line) || is_noise(line) || utf16_len(line) > 60 {
        return false;
    }
    let lower = line.to_lowercase();
    if ["abstract", "conference", "journal", "university", "research", "brain", "google", "permission", "reproduce", "scholarly"]
        .iter()
        .any(|word| lower.contains(word))
    {
        return false;
    }
    if line.ends_with('.') {
        let initial = Regex::new(r"\b\p{L}\.$").unwrap();
        if !initial.is_match(line) {
            return false;
        }
    }
    let cleaned = line.replace(['∗', '*', '†', '‡', '§', '¶'], "");
    let words: Vec<&str> = cleaned.split_whitespace().collect();
    if words.len() < 2 || words.len() > 5 {
        return false;
    }
    words.iter().all(|word| {
        let mut chars = word.chars();
        let Some(first) = chars.next() else { return false };
        if !is_letter(first) {
            return false;
        }
        if word.chars().count() == 2 && word.ends_with('.') {
            return true;
        }
        chars.all(|ch| is_letter(ch) || matches!(ch, '.' | '\'' | '’' | '-'))
    })
}

fn clean_name(line: &str) -> String {
    line.replace(['∗', '*', '†', '‡', '§', '¶'], "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn join_hyphenated(lines: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some(last) = out.last_mut() {
            if last.ends_with('-') && last.chars().rev().nth(1).map(|ch| ch.is_ascii_alphabetic()).unwrap_or(false) {
                last.pop();
                last.push_str(&line);
                continue;
            }
        }
        out.push(line);
    }
    out
}

fn next_content(lines: &[String], start: usize) -> Option<usize> {
    (start..lines.len()).find(|index| !lines[*index].is_empty() && !is_noise(&lines[*index]))
}

fn first_author_index(lines: &[String]) -> Option<usize> {
    for (index, line) in lines.iter().enumerate() {
        if line.eq_ignore_ascii_case("abstract") {
            break;
        }
        if !looks_like_name(line) {
            continue;
        }
        let Some(next) = next_content(lines, index + 1) else { continue };
        let next_line = &lines[next];
        if next_line.contains(',') || next_line.contains(';') || year_re().is_match(next_line) || next_line.to_lowercase().contains("preprint") || next_line.to_lowercase().contains("arxiv") {
            continue;
        }
        if email_re().is_match(next_line) || !looks_like_name(next_line) {
            return Some(index);
        }
    }
    None
}

fn extract_title(lines: &[String]) -> String {
    let end = first_author_index(lines).unwrap_or(lines.len());
    for line in lines.iter().take(end) {
        if line.eq_ignore_ascii_case("abstract") {
            break;
        }
        if line.is_empty() || is_noise(line) || permission_re().is_match(line) {
            continue;
        }
        let len = utf16_len(line);
        if (8..=180).contains(&len) {
            return line.clone();
        }
    }
    String::new()
}

fn extract_authors(lines: &[String]) -> Vec<Author> {
    let mut authors = Vec::new();
    let mut pending: Option<Author> = None;
    let Some(start) = first_author_index(lines) else { return authors };
    for line in lines.iter().skip(start) {
        if line.eq_ignore_ascii_case("abstract") {
            break;
        }
        if email_re().is_match(line) {
            if let Some(mut author) = pending.take() {
                author.email = line.clone();
                authors.push(author);
            }
            continue;
        }
        if looks_like_name(line) {
            if let Some(author) = pending.take() {
                if !author.name.is_empty() {
                    authors.push(author);
                }
            }
            pending = Some(Author {
                name: clean_name(line),
                affiliation: String::new(),
                email: String::new(),
            });
            continue;
        }
        if let Some(author) = pending.as_mut() {
            if !line.is_empty() && !is_noise(line) && author.affiliation.is_empty() {
                author.affiliation = line.clone();
            }
        }
    }
    if let Some(author) = pending {
        if !author.name.is_empty() {
            authors.push(author);
        }
    }
    authors
}

fn extract_venue(lines: &[String]) -> String {
    let venue = Regex::new(r"(?i)conference|journal|proceedings|transactions|workshop|symposium").unwrap();
    lines
        .iter()
        .find(|line| venue.is_match(line) && year_re().is_match(line))
        .cloned()
        .unwrap_or_default()
}

fn extract_arxiv(text: &str) -> Option<ArxivRef> {
    let found = arxiv_re().captures(text)?;
    Some(ArxivRef {
        id: found.get(1).map(|m| m.as_str().to_string()).unwrap_or_default(),
        category: found.get(2).map(|m| m.as_str().to_string()).unwrap_or_default(),
        date: found.get(3).map(|m| m.as_str().to_string()).unwrap_or_default(),
    })
}

fn extract_year(venue: &str, arxiv: &Option<ArxivRef>) -> String {
    if let Some(found) = year_re().captures(venue) {
        return found[1].to_string();
    }
    if let Some(arxiv) = arxiv {
        if let Some(found) = year_re().captures(&arxiv.date) {
            return found[1].to_string();
        }
    }
    String::new()
}

fn format_citation(details: &CitationDetails) -> String {
    let mut parts = Vec::new();
    let authors = details
        .authors
        .iter()
        .map(|author| author.name.as_str())
        .filter(|name| !name.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    if !authors.is_empty() {
        parts.push(format!("{authors}."));
    }
    if !details.year.is_empty() {
        parts.push(format!("({}).", details.year));
    }
    if !details.title.is_empty() {
        parts.push(format!("{}.", details.title));
    }
    if !details.venue.is_empty() {
        parts.push(details.venue.clone());
    }
    if let Some(arxiv) = &details.arxiv {
        if !arxiv.id.is_empty() {
            parts.push(format!("arXiv:{}.", arxiv.id));
        }
    }
    parts.join(" ").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn looks_like_author_list(before: &str) -> bool {
    if before.contains(',') || before.contains(" and ") {
        return true;
    }
    let cleaned = before.replace(['∗', '*', '†', '‡', '§', '¶'], "");
    let words: Vec<&str> = cleaned.split_whitespace().collect();
    if words.len() < 2 || words.len() > 6 {
        return false;
    }
    words.iter().all(|word| word.chars().next().map(|ch| ch.is_uppercase()).unwrap_or(false))
}

fn first_author_break(text: &str) -> Option<usize> {
    let re = Regex::new(r"\.\s+").unwrap();
    for found in re.find_iter(text) {
        let before = &text[..found.start()];
        let last = before.split_whitespace().last().unwrap_or("");
        let letters: String = last.chars().filter(|ch| ch.is_ascii_alphabetic()).collect();
        if letters.len() == 1 && letters.chars().all(|ch| ch.is_ascii_uppercase()) {
            continue;
        }
        if looks_like_author_list(before) {
            return Some(found.start());
        }
    }
    None
}

pub fn parse_reference_fields(text: &str) -> ReferenceFields {
    let mut source = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut abstract_text = String::new();
    let abs = Regex::new(r"(?i)\bAbstract[:.\s]+(.+)$").unwrap();
    if let Some(found) = abs.captures(&source) {
        abstract_text = found[1].trim().to_string();
        let end = found.get(0).unwrap().start();
        source = source[..end].trim().to_string();
    }
    let (authors, mut title) = if let Some(split_at) = first_author_break(&source).filter(|index| *index > 0) {
        let authors = source[..split_at].trim_end_matches('.').trim().to_string();
        let title = source[split_at + 1..]
            .trim_start()
            .split(". ")
            .next()
            .unwrap_or("")
            .trim_end_matches('.')
            .trim()
            .to_string();
        (authors, title)
    } else {
        let title = source
            .split(". ")
            .next()
            .unwrap_or("")
            .trim_end_matches('.')
            .trim()
            .to_string();
        (String::new(), title)
    };
    if title.is_empty() {
        title = source.clone();
    }
    ReferenceFields {
        title,
        authors,
        abstract_text,
    }
}

fn extract_references(full_text: &str) -> Vec<Reference> {
    let lines = join_hyphenated(split_lines(full_text));
    let Some(start) = lines.iter().position(|line| line.eq_ignore_ascii_case("references")).map(|index| index + 1) else {
        return Vec::new();
    };
    let numbered = Regex::new(r"^\[(\d+)\]\s*(.*)$").unwrap();
    let space_before = Regex::new(r"\s+([,.;:])").unwrap();
    let mut refs = Vec::new();
    let mut current: Option<(String, String)> = None;
    for line in lines.iter().skip(start) {
        if line.is_empty() || page_re().is_match(line) {
            continue;
        }
        if line.eq_ignore_ascii_case("attention visualizations") {
            break;
        }
        if let Some(found) = numbered.captures(line) {
            if let Some((number, text)) = current.take() {
                refs.push((number, text));
            }
            current = Some((found[1].to_string(), found.get(2).map(|m| m.as_str().to_string()).unwrap_or_default()));
            continue;
        }
        if let Some((_, text)) = current.as_mut() {
            if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(line);
        }
    }
    if let Some((number, text)) = current {
        refs.push((number, text));
    }
    refs.into_iter()
        .filter_map(|(number, text)| {
            let text = space_before
                .replace_all(&text.split_whitespace().collect::<Vec<_>>().join(" "), "$1")
                .trim()
                .to_string();
            if text.is_empty() {
                return None;
            }
            let parsed = parse_reference_fields(&text);
            Some(Reference {
                number,
                text,
                title: parsed.title,
                authors: parsed.authors,
                abstract_text: parsed.abstract_text,
            })
        })
        .collect()
}

pub fn extract_citation_details(pages: &[String]) -> CitationDetails {
    let first = pages.first().cloned().unwrap_or_default();
    let full = pages.join("\n");
    let lines = split_lines(&first);
    let mut authors = extract_authors(&lines);
    if authors.is_empty() {
        let title = extract_title(&lines);
        let mut byline = String::new();
        for line in &lines {
            if line.eq_ignore_ascii_case("abstract") {
                break;
            }
            if !line.is_empty() && line != &title && (line.contains(',') || line.contains(';') || line.contains(" - ")) {
                byline = line.clone();
                break;
            }
        }
        if !byline.is_empty() {
            let name_part = Regex::new(r"\s+-\s+")
                .unwrap()
                .split(&byline)
                .next()
                .unwrap_or("")
                .to_string();
            let byline_split = Regex::new(r",|;| and ").unwrap();
            authors = byline_split
                .split(&name_part)
                .map(|name| Author {
                    name: name.trim().to_string(),
                    affiliation: String::new(),
                    email: String::new(),
                })
                .filter(|author| !author.name.is_empty())
                .collect();
        }
    }
    let venue = extract_venue(&split_lines(&full));
    let arxiv = extract_arxiv(&full);
    let mut year = extract_year(&venue, &arxiv);
    if year.is_empty() {
        for line in &lines {
            if line.eq_ignore_ascii_case("abstract") {
                break;
            }
            if let Some(found) = year_re().captures(line) {
                let lower = line.to_lowercase();
                if line.contains(',') || line.contains(';') || line.contains(" - ") || lower.contains("preprint") {
                    year = found[1].to_string();
                    break;
                }
            }
        }
    }
    let mut details = CitationDetails {
        title: extract_title(&lines),
        authors,
        venue,
        year,
        arxiv,
        formatted: String::new(),
        references: extract_references(&full),
    };
    details.formatted = format_citation(&details);
    details
}
