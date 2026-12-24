use paper_reader_core::arxiv::{extract_arxiv_text, parse_arxiv_id};
use paper_reader_core::speech_skip::{
    front_matter_range, skip_front_matter_words, skip_trailing_words, strip_front_matter_html,
    strip_speech_text, strip_trailing_html, strip_trailing_speech_text,
    SpeechWord,
};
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
fn empty_word_list_has_no_front_matter() {
    assert!(front_matter_range(&[]).is_none());
}

#[test]
fn sample_front_matter_skips_authors() {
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
    ]);
    let range = front_matter_range(&sample).expect("front matter");
    assert_eq!(sample[range.title_end].text, "A.");
    assert_eq!(sample[range.abstract_index].text, "Abstract");
    let spoken = skip_front_matter_words(&sample);
    assert_eq!(spoken[0].text, "Sparse");
    assert!(spoken.iter().any(|word| word.text == "Abstract"));
    assert!(!spoken.iter().any(|word| word.text == "Researcher,"));
    assert!(!spoken.iter().any(|word| word.text == "Scholar"));
}

#[test]
fn trailing_references_are_removed() {
    let text = [
        "Sparse Retrieval for Scientific Papers",
        "Abstract",
        "We study section-level navigation.",
        "5 Conclusion",
        "The bookmarks work for any paper a reader opens.",
        "References",
        "[1] Document management.",
    ]
    .join("\n");
    let stripped = strip_trailing_speech_text(&text);
    assert!(stripped.contains("Abstract"));
    assert!(stripped.contains("Conclusion"));
    assert!(!stripped.contains("[1]"));
}

#[test]
fn bert_authors_are_not_spoken() {
    let spoken = strip_speech_text(
        "BERT : Pre-training of Deep Bidirectional Transformers for Language Understanding Jacob Devlin Ming-Wei Chang Kenton Lee Kristina Toutanova Affiliation: Google AI Language Email: {jacobdevlin}@google.com Abstract We introduce a new language representation model.",
    );
    assert!(spoken.contains("Language Understanding"));
    assert!(spoken.contains("Abstract We introduce"));
    assert!(!spoken.contains("Jacob Devlin"));
    assert!(!spoken.contains("google.com"));
}

#[test]
fn html_front_matter_and_appendix_are_stripped() {
    let html = [
        "<article>",
        "<h1>BERT</h1>",
        "<div class=\"ltx_authors\"><span class=\"ltx_personname\">Jacob Devlin</span></div>",
        "<div class=\"ltx_abstract\"><p>We introduce BERT.</p></div>",
        "<section><h2>1 Introduction</h2><p>Language models help.</p></section>",
        "<section class=\"ltx_bibliography\"><h2>References</h2><p>[1] Paper.</p></section>",
        "<section class=\"ltx_appendix\"><h2>Appendix A Additional Details</h2><p>Hidden appendix text.</p></section>",
        "</article>",
    ]
    .join("");
    let cleaned = strip_front_matter_html(&strip_trailing_html(&html));
    assert!(cleaned.contains("We introduce BERT"));
    assert!(!cleaned.contains("Jacob Devlin"));
    assert!(!cleaned.contains("Hidden appendix text"));
    let extracted = extract_arxiv_text(&html);
    assert!(extracted.contains("Hidden appendix text"));
    assert!(!strip_trailing_speech_text(&extracted).contains("Hidden appendix text"));
}

#[test]
fn parse_modern_arxiv_id() {
    assert_eq!(parse_arxiv_id("https://arxiv.org/abs/1706.03762"), "1706.03762");
}

#[test]
fn trailing_word_skip_keeps_body() {
    let words = vec![
        SpeechWord::from_text("Title"),
        SpeechWord::from_text("Abstract"),
        SpeechWord::from_text("Hello."),
    ];
    assert_eq!(skip_trailing_words(&words).len(), 3);
}
