//! Extract bibliography entries in PDF reading order and index their in-text citations.
//! All indices point to the original PDF words, including across line and page breaks.
use super::pdf::PlacedWord;
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

pub struct Reference {
    pub label: String,
    pub text: String,
    pub url: Option<String>,
}

#[derive(Default)]
pub struct ReferenceList {
    pub entries: Vec<Reference>,
    mentions: HashMap<usize, Vec<usize>>,
}

static HEADING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:\d+\.?\s+)?(?:references(?: and notes)?|bibliography|works cited|literature cited)\s*:?$")
        .unwrap()
});
static NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:\[\s*([0-9]{1,4})\s*\]|([0-9]{1,3})[.)](?:\s|$))\s*").unwrap());
static YEAR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(?:19|20)[0-9]{2}[a-z]?\b").unwrap());

struct Line {
    start: usize,
    text: String,
}

fn lines(words: &[PlacedWord]) -> Vec<Line> {
    let mut result = Vec::new();
    let mut first = 0;
    for end in 1..=words.len() {
        let last = &words[end - 1];
        if let Some(next) = words.get(end) {
            if next.page == last.page && next.x >= last.x - last.h * 0.4 && (next.y - last.y).abs() <= last.h * 0.4 {
                continue;
            }
        }
        let text = words[first..end]
            .iter()
            .map(|w| w.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        result.push(Line { start: first, text });
        first = end;
    }
    result
}

fn link(text: &str) -> Option<String> {
    static ARXIV: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)(?:arxiv(?:\s+preprint)?[, :]\s*(?:abs/)?|arxiv\.org/(?:abs|pdf|html)/|\babs/)(\d{4}\.\d{4,5}(?:v\d+)?)\b"
    ).unwrap()
    });
    static DOI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\b10\.\d{4,9}/[-._;()/:a-z0-9]+").unwrap());
    if let Some(id) = DOI.find(text) {
        return Some(format!("https://doi.org/{}", id.as_str().trim_end_matches(['.', ';'])));
    }
    if let Some(id) = ARXIV.captures(text) {
        return Some(format!("https://arxiv.org/abs/{}", &id[1]));
    }
    text.split_whitespace().find_map(|s| {
        let url = url::Url::parse(s.trim_end_matches(['.', ',', ';'])).ok()?;
        (matches!(url.scheme(), "http" | "https")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none())
        .then(|| url.to_string())
    })
}

fn author_year(text: &str) -> Option<String> {
    let year = YEAR.find(text)?;
    let author = text[..year.start()]
        .split([',', '&'])
        .next()?
        .split(" and ")
        .next()?
        .split(" et al")
        .next()?
        .trim_end_matches(['.', ' ', '('])
        .split_whitespace()
        .last()?;
    Some(format!("{author} {}", year.as_str()))
}

fn append(text: &mut String, line: &str) {
    if text.ends_with('-') && line.starts_with(char::is_lowercase) {
        text.pop();
    } else if !text.is_empty() {
        text.push(' ');
    }
    text.push_str(line);
}

impl ReferenceList {
    pub fn from_words(words: &[PlacedWord]) -> Self {
        let lines = lines(words);
        let Some(heading) = lines.iter().position(|line| HEADING.is_match(line.text.trim())) else {
            return Self::default();
        };
        let mut stop = words.len();
        let mut headers = HashSet::new();
        let mut repeated = HashSet::new();
        for (i, line) in lines.iter().enumerate() {
            if (i == 0 || words[lines[i - 1].start].page != words[line.start].page) && !headers.insert(&line.text) {
                repeated.insert(&line.text);
            }
        }
        let mut body = Vec::new();
        static END: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)^(?:appendi(?:x|ces)|supplementary (?:material|information)|acknowledg(?:e)?ments)\b")
                .unwrap()
        });
        for line in &lines[heading + 1..] {
            let word = &words[line.start];
            if repeated.contains(&line.text) || line.text.parse::<usize>().is_ok() {
                continue;
            }
            if let Some(first) = body.first().copied() {
                let first: &Line = first;
                let size = words[first.start].font_size;
                if END.is_match(&line.text)
                    || word.font_size > size * 1.22
                    || (word.page != words[body.last().unwrap().start].page && word.font_size < size * 0.75)
                {
                    stop = line.start;
                    break;
                }
            }
            body.push(line);
        }
        let Some(first) = body.first() else {
            return Self::default();
        };
        let numbered = NUMBER.is_match(&first.text);
        // Unnumbered bibliographies commonly use a hanging indent. A separate
        // left margin per column also handles columns split over different pages.
        let em = words[first.start].font_size.max(1.0);
        let margin = |l: &Line| words[l.start].x;
        let mut origins: Vec<f32> = body.iter().map(|l| margin(l)).collect();
        origins.sort_unstable_by(f32::total_cmp);
        origins.dedup_by(|a, b| (*a - *b).abs() < em * 0.3);
        let hanging = origins.windows(2).any(|p| (p[1] - p[0]) < em * 2.8);
        let mut entries: Vec<Reference> = Vec::new();
        for line in body {
            let marker = NUMBER.captures(&line.text);
            let start = if numbered {
                marker.is_some()
            } else if hanging {
                let i = origins.partition_point(|&x| x < margin(line) - em * 0.3);
                i == 0 || margin(line) - origins[i - 1] > em * 2.8
            } else {
                YEAR.is_match(&line.text) && line.text.starts_with(char::is_uppercase)
            };
            if start || entries.is_empty() {
                let label = marker
                    .as_ref()
                    .and_then(|m| m.get(1).or_else(|| m.get(2)))
                    .map(|num| format!("[{}]", num.as_str()))
                    .unwrap_or_default();
                entries.push(Reference {
                    label,
                    text: String::new(),
                    url: None,
                });
            }
            let skip = if numbered {
                marker.map_or(0, |m| m.get(0).unwrap().end())
            } else {
                0
            };
            append(&mut entries.last_mut().unwrap().text, &line.text[skip..]);
        }
        entries.retain(|entry| !entry.text.is_empty());
        for entry in &mut entries {
            entry.url = link(&entry.text);
            if entry.label.is_empty() {
                entry.label = author_year(&entry.text).unwrap_or_default();
            }
        }
        let mut list = Self {
            entries,
            ..Self::default()
        };
        list.index(&words[..lines[heading].start], 0);
        list.index(&words[stop..], stop);
        list
    }

    pub fn at(&self, word_index: usize) -> &[usize] {
        self.mentions.get(&word_index).map(Vec::as_slice).unwrap_or_default()
    }

    fn index(&mut self, words: &[PlacedWord], base: usize) {
        let mut text = String::new();
        let mut offsets = Vec::new();
        for w in words {
            if !text.is_empty() {
                text.push(' ');
            }
            offsets.push(text.len());
            text.push_str(&w.text);
        }
        let mut lookup: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, r) in self.entries.iter().enumerate() {
            lookup.entry(r.label.to_lowercase()).or_default().push(i);
        }
        let mut mark = |start: usize, end: usize, ids: Vec<usize>| {
            if ids.is_empty() {
                return;
            }
            let from = offsets.partition_point(|&x| x <= start).saturating_sub(1);
            let to = offsets.partition_point(|&x| x < end);
            for i in from..to {
                let slot = self.mentions.entry(base + i).or_default();
                for &id in &ids {
                    if !slot.contains(&id) {
                        slot.push(id);
                    }
                }
            }
        };
        static GROUP: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"\[\s*([0-9]{1,4}(?:\s*[,;–—-]\s*[0-9]{1,4})*)\s*\]").unwrap());
        for m in GROUP.captures_iter(&text) {
            let mut ids = Vec::new();
            for component in m[1].split([',', ';']) {
                let mut numbers = component
                    .split(['-', '–', '—'])
                    .filter_map(|s| s.trim().parse::<usize>().ok());
                let Some(first) = numbers.next() else {
                    continue;
                };
                let last = numbers.next().unwrap_or(first);
                if last.saturating_sub(first) > self.entries.len() {
                    continue;
                }
                for n in first..=last {
                    if let Some(matches) = lookup.get(&format!("[{n}]")) {
                        ids.extend_from_slice(matches);
                    }
                }
            }
            let full = m.get(0).unwrap();
            mark(full.start(), full.end(), ids);
        }
        static AUTHOR: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
            r"([\p{Lu}][\p{L}\p{M}0-9’'-]*)(?:\s+et\s+al\.?|\s+(?:and|&)\s+[\p{L}’'-]+)?\s*,?\s*\(?((?:19|20)[0-9]{2}[a-z]?)\b"
        ).unwrap()
        });
        for m in AUTHOR.captures_iter(&text) {
            let key = format!("{} {}", &m[1], &m[2]).to_lowercase();
            if let Some(ids) = lookup.get(&key) {
                let full = m.get(0).unwrap();
                mark(full.start(), full.end(), ids.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(lines: &[(f32, &str)]) -> ReferenceList {
        let words = lines
            .iter()
            .enumerate()
            .map(|(i, &(x, text))| PlacedWord {
                x,
                y: i as f32 * 15.,
                w: 100.,
                h: 10.,
                font_size: 10.,
                page: 0,
                text: text.into(),
            })
            .collect::<Vec<_>>();
        ReferenceList::from_words(&words)
    }

    #[test]
    fn sample_bibliography() {
        let pdf = super::super::pdf::open_pdf(
            include_bytes!("../../../renderer/samples/sample-paper.pdf").to_vec(),
            1.,
        )
        .unwrap();
        assert_eq!(ReferenceList::from_words(&pdf.words).entries.len(), 2);
    }

    #[test]
    fn ranges_and_appendix_mentions_exclude_bibliography() {
        let refs = parse(&[
            (0., "See [1–2, 4]."),
            (0., "References"),
            (0., "[1] First. doi:10.1234/abc."),
            (0., "[2] Second. arXiv:2001.12345"),
            (0., "[4] Other."),
            (0., "Appendix A"),
            (0., "See [2]."),
        ]);
        assert_eq!(refs.at(0), &[0, 1, 2]);
        assert!(refs.at(2).is_empty());
        assert_eq!(refs.at(6), &[1]);
        assert_eq!(refs.entries[0].url.as_deref(), Some("https://doi.org/10.1234/abc"));
        assert_eq!(refs.entries[1].url.as_deref(), Some("https://arxiv.org/abs/2001.12345"));
        assert_eq!(refs.entries[2].text, "Other.");
    }

    #[test]
    fn author_year_across_columns() {
        let refs = parse(&[
            (0., "Chen et al. (2025)"),
            (0., "Smith, 2024"),
            (0., "Bibliography"),
            (0., "Chen, A. and B. Zhang. A long ti-"),
            (10., "tle. 2025."),
            (250., "John Smith, 2024. Text."),
            (260., "https://example.org/article."),
        ]);
        assert_eq!(refs.at(0), &[0]);
        assert_eq!(refs.at(1), &[1]);
        assert!(refs.entries[0].text.contains("title."));
        assert_eq!(refs.entries[1].url.as_deref(), Some("https://example.org/article"));
    }
}
