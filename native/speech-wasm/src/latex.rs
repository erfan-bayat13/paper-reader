//! Formula slice and LaTeX conversion for a copied selection.

use regex::Regex;

fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn looks_math(source: &str) -> bool {
    Regex::new(r"[=+\-−∑∫√^_]|\\[a-zA-Z]+").unwrap().is_match(source)
}

pub fn formula_slice(text: &str) -> String {
    let mut source = collapse(text);
    if source.is_empty() {
        return String::new();
    }
    let math = looks_math(&source);
    if math {
        let prose = Regex::new(r"\s(?:where|with|that is|because|since)\b").unwrap();
        if let Some(found) = prose.find(&source) {
            if utf16_len(&source[..found.start()]) > 6 && source[..found.start()].contains('=') {
                source = source[..found.start()].trim().to_string();
            }
        }
    }
    if utf16_len(&source) <= 220 && math {
        return source;
    }
    let call = Regex::new(r"[A-Za-z][A-Za-z0-9]*\s*\([^)]{0,40}\)\s*=\s*[^.]{3,140}").unwrap();
    if let Some(found) = call.find(&source) {
        return found.as_str().trim().to_string();
    }
    let equation = Regex::new(r"[^=]{0,40}=\s*[^.]{3,120}").unwrap();
    equation
        .find(&source)
        .map(|found| found.as_str().trim().to_string())
        .unwrap_or(source)
}

fn mapped(ch: char) -> Option<&'static str> {
    Some(match ch {
        '−' | '–' => "-",
        '×' => "\\times ",
        '·' => "\\cdot ",
        '≤' => "\\leq ",
        '≥' => "\\geq ",
        '≠' => "\\neq ",
        '≈' => "\\approx ",
        '∞' => "\\infty ",
        '∑' => "\\sum ",
        '∏' => "\\prod ",
        '∫' => "\\int ",
        '∂' => "\\partial ",
        '∇' => "\\nabla ",
        '√' => "\\sqrt ",
        'α' => "\\alpha ",
        'β' => "\\beta ",
        'γ' => "\\gamma ",
        'δ' => "\\delta ",
        'ε' => "\\epsilon ",
        'θ' => "\\theta ",
        'λ' => "\\lambda ",
        'μ' => "\\mu ",
        'π' => "\\pi ",
        'σ' => "\\sigma ",
        'φ' => "\\phi ",
        'ω' => "\\omega ",
        'Γ' => "\\Gamma ",
        'Δ' => "\\Delta ",
        'Θ' => "\\Theta ",
        'Λ' => "\\Lambda ",
        'Σ' => "\\Sigma ",
        'Φ' => "\\Phi ",
        'Ω' => "\\Omega ",
        _ => return None,
    })
}

pub fn to_latex(text: &str) -> String {
    let source = formula_slice(text);
    if source.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for ch in source.chars() {
        if let Some(mapped) = mapped(ch) {
            out.push_str(mapped);
        } else {
            out.push(ch);
        }
    }
    let out = collapse(&out);
    let already = Regex::new(r"^\$\$[\s\S]+\$\$$").unwrap().is_match(&out)
        || Regex::new(r"^\$[^$]+\$").unwrap().is_match(&out)
        || out.contains("\\begin{");
    if already {
        out
    } else {
        format!("${out}$")
    }
}
