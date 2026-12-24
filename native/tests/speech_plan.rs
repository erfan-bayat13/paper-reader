use paper_reader_core::speech_headings::HeadingRange;
use paper_reader_core::speech_plan::{index_for_time, sentence_ranges, RangeTiming};
use paper_reader_core::speech_skip::{front_matter_range, SpeechWord};
use serde_json::json;

fn words(items: &[(&str, &str)]) -> Vec<SpeechWord> {
    items
        .iter()
        .map(|(text, line)| SpeechWord {
            text: (*text).into(),
            page: Some(json!("1")),
            line: Some(json!(*line)),
            font_size: None,
        })
        .collect()
}

#[test]
fn title_then_abstract_skips_authors() {
    let sample = words(&[
        ("Sparse", "1:10"),
        ("Retrieval", "1:10"),
        ("for", "1:10"),
        ("Scientific", "1:10"),
        ("Papers", "1:10"),
        ("A.", "1:20"),
        ("Researcher,", "1:20"),
        ("B.", "1:20"),
        ("Scholar", "1:20"),
        ("Abstract", "1:40"),
        ("We", "1:50"),
        ("study", "1:50"),
        ("papers.", "1:50"),
    ]);
    let front = front_matter_range(&sample).expect("front matter");
    let ranges = sentence_ranges(&sample, sample.len(), 0, true, Some(&front), &[]);
    let spoken: Vec<String> = ranges
        .iter()
        .map(|range| {
            sample[range.start..range.end]
                .iter()
                .map(|word| word.text.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect();
    assert_eq!(spoken[0], "Sparse Retrieval for Scientific Papers");
    assert!(spoken.iter().any(|line| line.starts_with("Abstract")));
    assert!(!spoken.iter().any(|line| line.contains("Researcher") || line.contains("Scholar")));
}

#[test]
fn heading_is_its_own_range() {
    let sample = words(&[
        ("Introduction", "1:10"),
        ("A", "1:20"),
        ("reader", "1:20"),
        ("opens.", "1:20"),
    ]);
    let headings = vec![HeadingRange {
        start: 0,
        end: 1,
        text: "Introduction".into(),
        level: None,
        source: "pdf".into(),
    }];
    let ranges = sentence_ranges(&sample, sample.len(), 0, true, None, &headings);
    assert!(ranges[0].heading);
    assert_eq!(ranges[0].end, 1);
    assert_eq!(ranges[1].start, 1);
}

#[test]
fn highlight_follows_word_timing() {
    let timings = vec![
        RangeTiming { text: "Sparse".into(), start: 0.0, end: 0.4, index: 0 },
        RangeTiming { text: "Retrieval".into(), start: 0.4, end: 0.9, index: 1 },
    ];
    assert_eq!(index_for_time(&timings, 0.2), 0);
    assert_eq!(index_for_time(&timings, 0.5), 1);
}
