use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::OnceLock;

fn cached_regex(lock: &'static OnceLock<Regex>, pattern: &'static str) -> &'static Regex {
    lock.get_or_init(|| Regex::new(pattern).expect("speech pattern"))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SpeechWord {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub page: Option<Value>,
    #[serde(default)]
    pub line: Option<Value>,
    #[serde(default, rename = "fontSize")]
    pub font_size: Option<f64>,
}

impl SpeechWord {
    pub fn from_text(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }
}

pub fn token_text(word: &SpeechWord) -> &str {
    &word.text
}

pub fn normalize_token(word: &SpeechWord) -> String {
    let text = token_text(word);
    let start = text
        .char_indices()
        .find(|(_, ch)| ch.is_ascii_alphanumeric())
        .map(|(i, _)| i)
        .unwrap_or(text.len());
    let end = text
        .char_indices()
        .rev()
        .find(|(_, ch)| ch.is_ascii_alphanumeric())
        .map(|(i, ch)| i + ch.len_utf8())
        .unwrap_or(0);
    if start >= end {
        String::new()
    } else {
        text[start..end].to_string()
    }
}

fn heading_at(words: &[SpeechWord], index: usize) -> Option<(usize, &'static str)> {
    let first = normalize_token(words.get(index)?).to_lowercase();
    let second = words
        .get(index + 1)
        .map(normalize_token)
        .unwrap_or_default()
        .to_lowercase();
    if first.is_empty() {
        return None;
    }
    if first == "works" && second == "cited" {
        return Some((2, "references"));
    }
    if first == "literature" && second == "cited" {
        return Some((2, "references"));
    }
    if (first == "supplementary" || first == "supplemental")
        && (second == "material" || second == "materials" || second == "information" || second == "appendix")
    {
        return Some((2, "supplement"));
    }
    if first == "references" || first == "bibliography" {
        return Some((1, "references"));
    }
    if first == "appendix" || first == "appendices" {
        return Some((1, "appendix"));
    }
    if matches!(
        first.as_str(),
        "acknowledgements" | "acknowledgments" | "acknowledgment" | "acknowledgement"
    ) {
        return Some((1, "acknowledgements"));
    }
    if first.len() == 1 && first.chars().all(|ch| ch.is_ascii_alphabetic()) && second == "appendix" {
        return Some((2, "appendix"));
    }
    if first == "appendix" && second.len() == 1 && second.chars().all(|ch| ch.is_ascii_alphabetic()) {
        return Some((2, "appendix"));
    }
    if (first == "appendix" || first == "appendices") && !second.is_empty() {
        return Some((1, "appendix"));
    }
    None
}

fn page_of(words: &[SpeechWord], index: usize) -> String {
    match words.get(index).and_then(|word| word.page.as_ref()) {
        Some(Value::String(page)) if !page.is_empty() => page.clone(),
        Some(Value::Number(page)) => page.to_string(),
        _ => String::new(),
    }
}

fn is_lower_continuation(word: Option<&SpeechWord>) -> bool {
    let Some(word) = word else {
        return false;
    };
    let text = token_text(word);
    if text.is_empty() || text.starts_with('[') {
        return false;
    }
    text.chars().next().map(|ch| ch.is_ascii_lowercase()).unwrap_or(false)
}

fn previous_ends_unit(words: &[SpeechWord], index: usize) -> bool {
    if index == 0 {
        return false;
    }
    let prev = token_text(&words[index - 1]);
    let prev_norm = normalize_token(&words[index - 1]);
    static ENDS: OnceLock<Regex> = OnceLock::new();
    static NUMBER: OnceLock<Regex> = OnceLock::new();
    static INITIAL: OnceLock<Regex> = OnceLock::new();
    if cached_regex(&ENDS, r#"[.!?]["')\]]?$"#).is_match(prev) {
        return true;
    }
    if cached_regex(&NUMBER, r"^\d+(\.\d+)*$").is_match(&prev_norm) {
        return true;
    }
    cached_regex(&INITIAL, r"^[A-Z]$").is_match(&prev_norm)
}

fn starts_new_page(words: &[SpeechWord], index: usize) -> bool {
    if index == 0 {
        return false;
    }
    let page = page_of(words, index);
    let prev = page_of(words, index - 1);
    !page.is_empty() && !prev.is_empty() && page != prev
}

fn is_trailing_heading(words: &[SpeechWord], index: usize, heading: (usize, &str)) -> bool {
    if index == 0 {
        return false;
    }
    let next = words.get(index + heading.0);
    if is_lower_continuation(next) {
        return false;
    }
    if previous_ends_unit(words, index) || starts_new_page(words, index) {
        return true;
    }
    let prev = normalize_token(&words[index - 1]).to_lowercase();
    prev == "conclusion" || prev == "conclusions" || prev == "discussion"
}

pub fn body_word_count(words: &[SpeechWord]) -> usize {
    if words.is_empty() {
        return 0;
    }
    let min_index = 8.min(words.len().saturating_sub(1).max(1));
    for i in min_index..words.len() {
        if let Some(heading) = heading_at(words, i) {
            if is_trailing_heading(words, i, heading) {
                return i;
            }
        }
    }
    words.len()
}

pub fn skip_trailing_words(words: &[SpeechWord]) -> Vec<SpeechWord> {
    words[..body_word_count(words)].to_vec()
}

pub fn strip_trailing_speech_text(text: &str) -> String {
    let source = text;
    if source.trim().is_empty() {
        return String::new();
    }
    let lines: Vec<&str> = source.split('\n').collect();
    let mut kept = Vec::new();
    let mut seen_body = false;
    for line in lines {
        let words: Vec<SpeechWord> = line
            .split_whitespace()
            .map(SpeechWord::from_text)
            .collect();
        if !words.is_empty() {
            seen_body = true;
        }
        if seen_body && !words.is_empty() {
            if let Some(heading) = heading_at(&words, 0) {
                let next = words.get(heading.0);
                let heading_line = heading.1 == "appendix"
                    || heading.1 == "acknowledgements"
                    || words.len() <= 12
                    || !is_lower_continuation(next);
                if heading_line {
                    return kept.join("\n").trim().to_string();
                }
            }
        }
        kept.push(line);
    }
    let joined = kept.join("\n");
    let flat: Vec<SpeechWord> = joined
        .split_whitespace()
        .map(SpeechWord::from_text)
        .collect();
    let count = body_word_count(&flat);
    if count < flat.len() {
        return flat[..count]
            .iter()
            .map(|word| word.text.clone())
            .collect::<Vec<_>>()
            .join(" ");
    }
    joined.trim().to_string()
}

fn find_matching_section_end(html: &str, open_end: usize) -> Option<usize> {
    let tag = Regex::new(r"(?i)</?section\b[^>]*>").unwrap();
    let mut depth = 1i32;
    for mat in tag.find_iter(&html[open_end..]) {
        if mat.as_str().chars().nth(1) == Some('/') {
            depth -= 1;
        } else {
            depth += 1;
        }
        if depth == 0 {
            return Some(open_end + mat.end());
        }
    }
    None
}

fn remove_class_sections(html: &str, class_token: &str) -> String {
    let mut source = html.to_string();
    let open = Regex::new(&format!(
        r#"(?i)<section\b[^>]*class=(?:"[^"]*\b{}\b[^"]*"|'[^']*\b{}\b[^']*')[^>]*>"#,
        regex::escape(class_token),
        regex::escape(class_token)
    ))
    .unwrap();
    loop {
        let Some(mat) = open.find(&source) else {
            break;
        };
        match find_matching_section_end(&source, mat.end()) {
            Some(end) => {
                source = format!("{}{}", &source[..mat.start()], &source[end..]);
            }
            None => {
                source = source[..mat.start()].to_string();
                break;
            }
        }
    }
    source
}

fn heading_plain_html(html: &str) -> String {
    let tags = Regex::new(r"<[^>]+>").unwrap();
    let space = Regex::new(r"\s+").unwrap();
    space.replace_all(&tags.replace_all(html, " "), " ").trim().to_string()
}

fn remove_acknowledgement_sections(html: &str) -> String {
    let mut source = html.to_string();
    let heading = Regex::new(r"(?is)<h[1-6]\b[^>]*>[\s\S]*?</h[1-6]>").unwrap();
    loop {
        let mut removed = false;
        for mat in heading.find_iter(&source.clone()) {
            let title = heading_plain_html(mat.as_str()).to_lowercase();
            if !Regex::new(r"^acknowledg(e)?ments?$").unwrap().is_match(&title) {
                continue;
            }
            let before = source[..mat.start()].to_string();
            let section_open = before.to_lowercase().rfind("<section");
            if section_open.is_none() {
                source = source[..mat.start()].to_string();
                removed = true;
                break;
            }
            let section_open = section_open.unwrap();
            let open_end = source[section_open..].find('>').map(|i| section_open + i).unwrap_or(section_open);
            match find_matching_section_end(&source, open_end + 1) {
                Some(end) => {
                    source = format!("{}{}", &source[..section_open], &source[end..]);
                }
                None => {
                    source = source[..mat.start()].to_string();
                }
            }
            removed = true;
            break;
        }
        if !removed {
            break;
        }
    }
    source
}

pub fn strip_trailing_html(html: &str) -> String {
    let mut source = html.to_string();
    source = remove_class_sections(&source, "ltx_appendix");
    source = remove_class_sections(&source, "ltx_bibliography");
    remove_acknowledgement_sections(&source)
}

fn find_matching_tag_end(html: &str, tag_name: &str, open_end: usize) -> Option<usize> {
    let tag = Regex::new(&format!(r"(?i)</?{}\b[^>]*>", regex::escape(tag_name))).unwrap();
    let mut depth = 1i32;
    for mat in tag.find_iter(&html[open_end..]) {
        if mat.as_str().chars().nth(1) == Some('/') {
            depth -= 1;
        } else {
            depth += 1;
        }
        if depth == 0 {
            return Some(open_end + mat.end());
        }
    }
    None
}

fn remove_class_blocks(html: &str, tag_name: &str, class_token: &str) -> String {
    let mut source = html.to_string();
    let open = Regex::new(&format!(
        r#"(?i)<{}\b[^>]*class=(?:"[^"]*\b{}\b[^"]*"|'[^']*\b{}\b[^']*')[^>]*>"#,
        regex::escape(tag_name),
        regex::escape(class_token),
        regex::escape(class_token)
    ))
    .unwrap();
    loop {
        let Some(mat) = open.find(&source) else {
            break;
        };
        match find_matching_tag_end(&source, tag_name, mat.end()) {
            Some(end) => source = format!("{}{}", &source[..mat.start()], &source[end..]),
            None => {
                source = source[..mat.start()].to_string();
                break;
            }
        }
    }
    source
}

pub fn strip_front_matter_html(html: &str) -> String {
    let mut source = html.to_string();
    source = remove_class_blocks(&source, "div", "ltx_authors");
    source = remove_class_blocks(&source, "div", "ltx_author_notes");
    let aff = Regex::new(r#"(?is)<span\b[^>]*class=(?:"[^"]*\bltx_role_affiliation\b[^"]*"|'[^']*\bltx_role_affiliation\b[^']*')[^>]*>[\s\S]*?</span>"#).unwrap();
    let email = Regex::new(r#"(?is)<span\b[^>]*class=(?:"[^"]*\bltx_role_email\b[^"]*"|'[^']*\bltx_role_email\b[^']*')[^>]*>[\s\S]*?</span>"#).unwrap();
    source = aff.replace_all(&source, " ").into_owned();
    email.replace_all(&source, " ").into_owned()
}

fn is_abstract_token(word: &SpeechWord) -> bool {
    normalize_token(word).eq_ignore_ascii_case("abstract")
}

fn line_key(word: &SpeechWord) -> String {
    match word.line.as_ref() {
        Some(Value::String(line)) if !line.is_empty() => line.clone(),
        Some(Value::Number(line)) => line.to_string(),
        _ => String::new(),
    }
}

fn distinct_line_count(words: &[SpeechWord], end: usize) -> usize {
    let mut seen = std::collections::HashSet::new();
    let mut count = 0;
    for word in words.iter().take(end) {
        let key = line_key(word);
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        count += 1;
    }
    count
}

fn line_words(words: &[SpeechWord], start: usize, end: usize) -> (Vec<SpeechWord>, usize) {
    let key = line_key(&words[start]);
    let mut line = Vec::new();
    let mut index = start;
    while index < end && (key.is_empty() || line_key(&words[index]) == key) {
        line.push(words[index].clone());
        index += 1;
        if key.is_empty() {
            break;
        }
    }
    (line, if key.is_empty() { start + 1 } else { index })
}

fn is_abstract_heading(words: &[SpeechWord], index: usize) -> bool {
    if index >= words.len() || !is_abstract_token(&words[index]) {
        return false;
    }
    let raw = token_text(&words[index]);
    if raw.is_empty() {
        return false;
    }
    if !raw.starts_with('A') && raw.to_uppercase() != raw {
        return false;
    }
    let key = line_key(&words[index]);
    let lines_useful = !key.is_empty() && distinct_line_count(words, (index + 8).min(words.len())) > 1;
    if lines_useful {
        let start_of_line = index == 0 || line_key(&words[index - 1]) != key;
        if !start_of_line {
            return false;
        }
        let (line, _) = line_words(words, index, words.len());
        return line.len() <= 3;
    }
    static LOWER: OnceLock<Regex> = OnceLock::new();
    if index > 0 && cached_regex(&LOWER, r"^[a-z]+$").is_match(token_text(&words[index - 1])) {
        return false;
    }
    true
}

pub fn find_abstract_index(words: &[SpeechWord], max_scan: usize) -> Option<usize> {
    let limit = words.len().min(if max_scan == 0 { 800 } else { max_scan });
    (0..limit).find(|&i| is_abstract_heading(words, i))
}

fn is_lower_word(text: &str) -> bool {
    text == text.to_lowercase() && text.chars().any(|ch| ch.is_ascii_lowercase())
}

fn is_name_token(text: &str) -> bool {
    static INITIAL: OnceLock<Regex> = OnceLock::new();
    static NAME: OnceLock<Regex> = OnceLock::new();
    cached_regex(&INITIAL, r"^[A-Z]\.$").is_match(text)
        || cached_regex(&NAME, r"^[A-Z][A-Za-z'’\-]+,?$").is_match(text)
}

fn is_front_matter_word(text: &str) -> bool {
    static FRONT: OnceLock<Regex> = OnceLock::new();
    let norm = text
        .trim_matches(|ch: char| !ch.is_ascii_alphanumeric())
        .to_lowercase();
    cached_regex(
        &FRONT,
        r"^(affiliation|email|university|institute|department|college|laboratory|correspondence|faculty|proceedings|preprint|conference|workshop|symposium|journal)$",
    )
    .is_match(&norm)
}

fn name_run_length(words: &[SpeechWord], start: usize, end: usize) -> usize {
    let mut run = 0;
    for word in words.iter().take(end).skip(start) {
        if !is_name_token(token_text(word)) {
            break;
        }
        run += 1;
    }
    run
}

fn saw_lower_before(words: &[SpeechWord], index: usize) -> bool {
    words.iter().take(index).any(|word| is_lower_word(token_text(word)))
}

fn hard_front_matter_at(words: &[SpeechWord], index: usize) -> bool {
    let text = token_text(&words[index]);
    static INITIAL: OnceLock<Regex> = OnceLock::new();
    cached_regex(&INITIAL, r"^[A-Z]\.$").is_match(text)
        || text.contains('@')
        || is_front_matter_word(text)
        || (text.ends_with(',') && text.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false))
}

fn hyphen_author_start(words: &[SpeechWord], index: usize, stop: usize) -> Option<usize> {
    let mut hyphen = None;
    for i in index..stop {
        let text = token_text(&words[i]);
        if is_lower_word(text) && i > index {
            break;
        }
        if text.contains('-') && is_name_token(text) {
            hyphen = Some(i);
            break;
        }
    }
    let hyphen = hyphen?;
    let mut start = hyphen;
    let mut walked = 0;
    while start > index && walked < 2 && is_name_token(token_text(&words[start - 1])) {
        start -= 1;
        walked += 1;
    }
    Some(start)
}

fn starts_front_matter_at(words: &[SpeechWord], index: usize, stop: usize) -> bool {
    if index == 0 || index >= stop {
        return false;
    }
    if hard_front_matter_at(words, index) {
        return true;
    }
    if !saw_lower_before(words, index) {
        return false;
    }
    hyphen_author_start(words, index, stop) == Some(index) && name_run_length(words, index, stop) >= 4
}

fn line_looks_like_front_matter(words: &[SpeechWord]) -> bool {
    if words.is_empty() {
        return false;
    }
    let texts: Vec<&str> = words.iter().map(token_text).collect();
    let joined = texts.join(" ");
    if joined.contains('@') {
        return true;
    }
    static INITIAL: OnceLock<Regex> = OnceLock::new();
    if texts.iter().any(|text| cached_regex(&INITIAL, r"^[A-Z]\.$").is_match(text) || is_front_matter_word(text)) {
        return true;
    }
    let lower = texts.iter().filter(|text| is_lower_word(text)).count();
    let names = texts.iter().filter(|text| is_name_token(text)).count();
    if joined.contains(',') && names >= 2 {
        return true;
    }
    names >= 3 && lower == 0
}

fn front_matter_cut(words: &[SpeechWord], continued: bool) -> usize {
    if words.is_empty() {
        return 0;
    }
    if line_looks_like_front_matter(words)
        && !(continued
            && words.len() <= 3
            && !words.iter().any(|word| {
                let text = token_text(word);
                static INITIAL: OnceLock<Regex> = OnceLock::new();
                cached_regex(&INITIAL, r"^[A-Z]\.$").is_match(text)
                    || text.contains('@')
                    || is_front_matter_word(text)
                    || text.ends_with(',')
            }))
    {
        if !(continued && words.len() <= 3) {
            return 0;
        }
    }
    for i in 1..words.len() {
        if starts_front_matter_at(words, i, words.len()) {
            return i;
        }
    }
    if continued && words.len() > 3 && words.iter().all(|word| is_name_token(token_text(word))) {
        for split in 1..=3 {
            if split < words.len() && name_run_length(words, split, words.len()) >= 4 {
                return split;
            }
        }
        return 0;
    }
    words.len()
}

fn ends_open_title(line: &[SpeechWord]) -> bool {
    let last = line.last().map(token_text).unwrap_or("");
    static TRAIL: OnceLock<Regex> = OnceLock::new();
    if cached_regex(&TRAIL, r"[-–:,]$").is_match(last) {
        return true;
    }
    let norm = last
        .trim_matches(|ch: char| !ch.is_ascii_alphanumeric())
        .to_string();
    !norm.is_empty() && norm == norm.to_lowercase() && norm.chars().any(|ch| ch.is_ascii_lowercase())
}

fn collapsed_title_end(words: &[SpeechWord], stop: usize) -> usize {
    for i in 1..stop {
        if starts_front_matter_at(words, i, stop) {
            return i;
        }
    }
    stop
}

pub fn title_end_index(words: &[SpeechWord], stop_index: usize) -> usize {
    let stop = if stop_index > 0 { stop_index.min(words.len()) } else { 0 };
    if stop == 0 {
        return 0;
    }
    if line_key(&words[0]).is_empty() || distinct_line_count(words, stop) <= 1 {
        return collapsed_title_end(words, stop);
    }
    let mut index = 0;
    let mut previous: Option<Vec<SpeechWord>> = None;
    let mut saw_title = false;
    while index < stop {
        let (line, next) = line_words(words, index, stop);
        let same_large_title = matches!((words[0].font_size, words[index].font_size),
            (Some(first), Some(current)) if first > 0.0 && current >= first * 0.95
                && words[index..stop].iter().any(|w| w.font_size.is_some_and(|size| size < first * 0.8)));
        let continued = saw_title && (same_large_title || previous.as_ref().is_some_and(|prev| ends_open_title(prev)));
        if saw_title && !continued && line_looks_like_front_matter(&line) {
            break;
        }
        if saw_title && !continued {
            let lower = line.iter().any(|word| is_lower_word(token_text(word)));
            if !lower {
                break;
            }
        }
        let cut = if same_large_title && line.iter().all(|w| w.font_size == words[0].font_size) {
            line.len()
        } else {
            front_matter_cut(&line, continued || !saw_title)
        };
        if cut < line.len() {
            return index + cut;
        }
        if !saw_title && cut == 0 {
            return stop.min(index + 1);
        }
        saw_title = true;
        previous = Some(line[..cut].to_vec());
        index = next;
    }
    if index >= stop {
        return collapsed_title_end(words, stop);
    }
    index
}

fn first_front_matter_index(words: &[SpeechWord], stop: usize) -> usize {
    for i in 1..stop {
        let (line, _) = line_words(words, i, stop);
        if starts_front_matter_at(words, i, stop) || line_looks_like_front_matter(&line) {
            let key = line_key(&words[i]);
            if key.is_empty() || i == 0 || line_key(&words[i - 1]) != key {
                return i;
            }
        }
    }
    stop
}

fn looks_like_body_start(words: &[SpeechWord], index: usize) -> bool {
    if is_abstract_heading(words, index) {
        return true;
    }
    let text = token_text(&words[index]);
    static NUMBER: OnceLock<Regex> = OnceLock::new();
    if cached_regex(&NUMBER, r"^\d+(\.\d+)*$").is_match(&normalize_token(&words[index])) {
        return true;
    }
    if text.is_empty() || is_lower_word(text) || hard_front_matter_at(words, index) || text.contains('@') {
        return false;
    }
    let next = words.get(index + 1).map(token_text).unwrap_or("");
    text.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false) && is_lower_word(next)
}

fn front_matter_resume_index(words: &[SpeechWord], title_end: usize) -> usize {
    if words.is_empty() {
        return title_end;
    }
    let limit = words.len().min(title_end + 80);
    let lines_useful = !line_key(&words[0]).is_empty() && distinct_line_count(words, limit) > 1;
    if !lines_useful {
        let mut skipped = false;
        for i in title_end..limit {
            if skipped && looks_like_body_start(words, i) {
                return i;
            }
            if hard_front_matter_at(words, i)
                || starts_front_matter_at(words, i, limit)
                || is_name_token(token_text(&words[i]))
                || token_text(&words[i]).contains('@')
            {
                skipped = true;
                continue;
            }
            if !skipped {
                return title_end;
            }
        }
        return if skipped { limit } else { title_end };
    }
    let mut index = title_end;
    let mut saw_front = false;
    while index < limit {
        let (line, next) = line_words(words, index, limit);
        if line.is_empty() {
            index = next;
            continue;
        }
        if line_looks_like_front_matter(&line) || starts_front_matter_at(words, index, limit) {
            saw_front = true;
            index = next;
            continue;
        }
        let lower = line.iter().filter(|word| is_lower_word(token_text(word))).count();
        if saw_front && (lower >= 2 || looks_like_body_start(words, index)) {
            return index;
        }
        if !saw_front {
            return title_end;
        }
        index = next;
    }
    if saw_front { index } else { title_end }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrontMatterRange {
    #[serde(rename = "titleEnd")]
    pub title_end: usize,
    #[serde(rename = "abstractIndex")]
    pub abstract_index: usize,
}

pub fn front_matter_range(words: &[SpeechWord]) -> Option<FrontMatterRange> {
    if words.is_empty() {
        return None;
    }
    if let Some(abstract_index) = find_abstract_index(words, 800) {
        if abstract_index > 0 {
            let mut title_end = title_end_index(words, abstract_index);
            if title_end == 0 || title_end >= abstract_index {
                title_end = first_front_matter_index(words, abstract_index);
            }
            if title_end == 0 || title_end >= abstract_index {
                return None;
            }
            return Some(FrontMatterRange {
                title_end,
                abstract_index,
            });
        }
    }
    let open_end = title_end_index(words, words.len().min(160));
    let resume = front_matter_resume_index(words, open_end);
    if open_end > 0 && resume > open_end {
        return Some(FrontMatterRange {
            title_end: open_end,
            abstract_index: resume,
        });
    }
    None
}

pub fn skip_front_matter_words(words: &[SpeechWord]) -> Vec<SpeechWord> {
    match front_matter_range(words) {
        Some(range) => {
            let mut out = words[..range.title_end].to_vec();
            out.extend_from_slice(&words[range.abstract_index..]);
            out
        }
        None => words.to_vec(),
    }
}

fn words_from_speech_lines(text: &str) -> Vec<SpeechWord> {
    let mut words = Vec::new();
    for (i, line) in text.split('\n').enumerate() {
        for part in line.split_whitespace() {
            words.push(SpeechWord {
                text: part.to_string(),
                page: Some(Value::String("1".into())),
                line: Some(Value::String(format!("t:{i}"))),
                font_size: None,
            });
        }
    }
    words
}

pub fn strip_front_matter_speech_text(text: &str) -> String {
    if text.trim().is_empty() {
        return String::new();
    }
    let mut words = words_from_speech_lines(text);
    if words.is_empty() {
        words = text.split_whitespace().map(SpeechWord::from_text).collect();
    }
    skip_front_matter_words(&words)
        .iter()
        .map(|word| word.text.clone())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn ends_spoken_sentence(text: &str, next_text: &str) -> bool {
    static ENDS: OnceLock<Regex> = OnceLock::new();
    static INITIAL: OnceLock<Regex> = OnceLock::new();
    static ABBREV: OnceLock<Regex> = OnceLock::new();
    if !cached_regex(&ENDS, r#"[.!?]["')\]]?$"#).is_match(text) {
        return false;
    }
    if cached_regex(&INITIAL, r"^[A-Z]\.$").is_match(text) {
        return false;
    }
    if cached_regex(&ABBREV, r"(?i)^(Dr|Mr|Mrs|Ms|Prof|Sr|Jr|vs|etc|al|Fig|Eq|No|St)\.$").is_match(text) {
        return false;
    }
    if !next_text.is_empty() && next_text.chars().next().map(|ch| ch.is_ascii_lowercase()).unwrap_or(false) {
        return false;
    }
    true
}

pub fn strip_speech_text(text: &str) -> String {
    strip_front_matter_speech_text(&strip_trailing_speech_text(text))
}

pub fn words_from_json(value: &Value) -> Vec<SpeechWord> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    if let Some(text) = item.as_str() {
                        SpeechWord::from_text(text)
                    } else {
                        serde_json::from_value(item.clone()).unwrap_or_default()
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}
