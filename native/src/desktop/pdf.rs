use crate::speech_headings::{assign_word_lines, MeasuredWord};
use crate::speech_skip::SpeechWord;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{render, PixmapSettings, RenderCache, RenderSettings};
use hayro_interpret::font::{Glyph, GlyphRun};
use hayro_interpret::hayro_cmap::BfString;
use hayro_interpret::kurbo::{Affine, BezPath, Point};
use hayro_interpret::util::TransformExt;
use hayro_interpret::{
    interpret_page, BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image,
    ImageDrawProps, InterpreterCache, InterpreterSettings, SoftMask,
};
use hayro_syntax::Pdf;

pub struct PageLayout {
    pub width: f32,
    pub height: f32,
    pub words: std::ops::Range<usize>,
}

#[derive(Clone)]
pub struct PlacedWord {
    pub text: String,
    pub page: usize,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub font_size: f32,
}

pub struct OpenPdf {
    pdf: Pdf,
    scale: f32,
    pub pages: Vec<PageLayout>,
    pub skipped: std::ops::Range<usize>,
    pub offsets: Vec<(usize, usize)>,
    pub words: Vec<PlacedWord>,
    pub speech_words: Vec<SpeechWord>,
}

#[derive(Clone)]
struct GlyphMark {
    text: String,
    x: f32,
    y: f32,
    size: f32,
    advance: f32,
}

/// PDF glyph transforms include a 1/1000 em scale, so one em is 1000 glyph units.
const GLYPH_EM: f64 = 1000.0;

struct TextDevice {
    glyphs: Vec<GlyphMark>,
    scale: f32,
}

impl Device<'_> for TextDevice {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'_>, _: &DrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(
        &mut self,
        _: f32,
        _: Option<SoftMask<'_>>,
        _: BlendMode,
        _: bool,
        _: bool,
    ) {
    }
    fn draw_image(&mut self, _: Image<'_, '_>, _: ImageDrawProps<'_>) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}

    fn draw_glyph_run(&mut self, glyph_run: &GlyphRun<'_, '_>, props: DrawProps<'_>, _: &DrawMode) {
        for glyph in glyph_run.glyphs() {
            let Some(unicode) = glyph.as_unicode() else {
                continue;
            };
            let text = match unicode {
                BfString::Char(ch) => ch.to_string(),
                BfString::String(value) => value,
            };
            if text.is_empty() {
                continue;
            }
            let transform = props.transform * glyph.transform();
            let origin = transform * Point::ZERO;
            let size = {
                let up = transform * Point::new(0.0, GLYPH_EM);
                let dx = (up.x - origin.x) as f32;
                let dy = (up.y - origin.y) as f32;
                (dx * dx + dy * dy).sqrt().max(4.0) * self.scale
            };
            // The distance to the next origin includes any PDF text-positioning
            // adjustment. Use the font metric to recover implicit word spaces.
            let width = match &**glyph {
                Glyph::Outline(g) => g.advance_width(),
                Glyph::Type3(g) => g.advance_width(),
            }
            .unwrap_or(500.0);
            let edge = transform * Point::new(width as f64, 0.0);
            self.glyphs.push(GlyphMark {
                text,
                x: origin.x as f32 * self.scale,
                y: origin.y as f32 * self.scale,
                size,
                advance: (edge.x - origin.x).abs() as f32 * self.scale,
            });
        }
    }
}

pub fn open_pdf(bytes: Vec<u8>, scale: f32) -> Result<OpenPdf, String> {
    let pdf = Pdf::new(bytes).map_err(|error| format!("Could not read the PDF: {error:?}"))?;
    let mut pages = Vec::new();
    let mut words = Vec::new();
    let scale = if scale.is_finite() && scale > 0.2 {
        scale
    } else {
        2.0
    };

    // Fonts and PDF resources are typically shared by every page of a paper.
    let interpret_cache = InterpreterCache::new();
    for (index, page) in pdf.pages().iter().enumerate() {
        let start = words.len();
        let transform = Affine::scale_non_uniform(scale as f64, scale as f64)
            * page.initial_transform(true).to_kurbo();
        let (width, height) = page.render_dimensions();
        let mut context = Context::new(
            transform,
            hayro_interpret::kurbo::Rect::new(
                0.0,
                0.0,
                (width * scale) as f64,
                (height * scale) as f64,
            ),
            &interpret_cache,
            page.xref(),
            InterpreterSettings::default(),
        );
        let mut device = TextDevice {
            glyphs: Vec::new(),
            scale: 1.0,
        };
        interpret_page(page, &mut context, &mut device);
        words.extend(group_words(index, &device.glyphs));
        pages.push(PageLayout {
            width: width * scale,
            height: height * scale,
            words: start..words.len(),
        });
    }

    drop(interpret_cache);
    let measured: Vec<MeasuredWord> = words
        .iter()
        .map(|word| MeasuredWord {
            text: word.text.clone(),
            page: (word.page + 1).to_string(),
            top: Some(word.y as f64),
            height: word.h as f64,
            font_size: word.font_size as f64,
        })
        .collect();
    let speech_words = assign_word_lines(&measured);
    let skipped = crate::speech_skip::front_matter_range(&speech_words)
        .map(|front| front.title_end..front.abstract_index)
        .unwrap_or_default();
    Ok(OpenPdf {
        pdf,
        scale,
        skipped,
        offsets: super::tools::word_offsets(&words),
        pages,
        words,
        speech_words,
    })
}

impl OpenPdf {
    // Word coordinates stay in layout units. Only raster resolution changes with zoom.
    pub fn rasterize(&self, index: usize, pixels_per_unit: f32) -> eframe::egui::ColorImage {
        let scale = self.scale * pixels_per_unit;
        let pixmap = render(
            &self.pdf.pages()[index],
            &RenderCache::new(),
            &InterpreterSettings::default(),
            &RenderSettings::default(),
            &PixmapSettings {
                x_scale: scale,
                y_scale: scale,
                bg_color: WHITE,
            },
        );
        eframe::egui::ColorImage::from_rgba_premultiplied(
            [pixmap.width() as usize, pixmap.height() as usize],
            pixmap.data_as_u8_slice(),
        )
    }
}

fn group_words(page: usize, glyphs: &[GlyphMark]) -> Vec<PlacedWord> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut x0 = 0.0f32;
    let mut y0 = 0.0f32;
    let mut x1 = 0.0f32;
    let mut size = 11.0f32;
    let mut last_x = 0.0f32;
    let mut last_y = 0.0f32;
    let mut last_advance = 0.0f32;

    let flush = |words: &mut Vec<PlacedWord>,
                 current: &mut String,
                 x0: f32,
                 y0: f32,
                 x1: f32,
                 size: f32| {
        let text = current.trim().to_string();
        current.clear();
        if text.is_empty() {
            return;
        }
        let top = (y0 - size * 0.82).max(0.0);
        words.push(PlacedWord {
            text,
            page,
            x: x0,
            y: top,
            w: (x1 - x0).max(size * 0.35),
            h: (size * 1.05).max(8.0),
            font_size: size,
        });
    };

    for glyph in glyphs {
        let space = glyph.text.chars().all(|ch| ch.is_whitespace());
        let new_line = !current.is_empty() && (glyph.y - last_y).abs() > size * 0.55;
        let gap = !current.is_empty() && glyph.x - (last_x + last_advance) > size * 0.14;
        if space || new_line || gap || glyph.x < last_x - size * 0.5 {
            flush(&mut words, &mut current, x0, y0, x1, size);
        }
        if space {
            last_x = glyph.x;
            last_y = glyph.y;
            last_advance = glyph.advance;
            continue;
        }
        if current.is_empty() {
            x0 = glyph.x;
            y0 = glyph.y;
            x1 = glyph.x + glyph.advance;
            size = glyph.size;
        }
        current.push_str(&glyph.text);
        x1 = (glyph.x + glyph.advance).max(x1);
        size = size.max(glyph.size);
        last_x = glyph.x;
        last_y = glyph.y;
        last_advance = glyph.advance;
    }
    flush(&mut words, &mut current, x0, y0, x1, size);
    words
}

pub fn word_at(words: &[PlacedWord], page: usize, x: f32, y: f32) -> Option<usize> {
    // Groups are appended in page order, so dragging need only hit-test one page.
    let start = words.partition_point(|word| word.page < page);
    words[start..]
        .iter()
        .take_while(|word| word.page == page)
        .position(|word| x >= word.x && x <= word.x + word.w && y >= word.y && y <= word.y + word.h)
        .map(|index| start + index)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech_headings::detect_pdf_heading_ranges;

    const SAMPLE: &[u8] = include_bytes!("../../../renderer/samples/sample-paper.pdf");

    #[test]
    fn text_positioning_recovers_spaces_but_preserves_kerning() {
        // Typesetters often encode a word break as a TJ positioning adjustment.
        // Keep the stream length and cross-reference offsets intact.
        let mut bytes = SAMPLE.to_vec();
        let title = b"(Sparse Retrieval for Scientific Papers) Tj";
        let offset = bytes.windows(title.len()).position(|w| w == title).unwrap();
        let positioned = b"[(Re)-25(ad)-250(the)-250(paper)] TJ";
        bytes[offset..offset + title.len()].fill(b' ');
        bytes[offset..offset + positioned.len()].copy_from_slice(positioned);

        for scale in [1.0, 2.0] {
            let pdf = open_pdf(bytes.clone(), scale).unwrap();
            let text: Vec<_> = pdf.speech_words[..3]
                .iter()
                .map(|w| w.text.as_str())
                .collect();
            assert_eq!(text, ["Read", "the", "paper"]);
            assert_eq!(&pdf.offsets[..3], &[(0, 4), (5, 8), (9, 14)]);
            let first = &pdf.words[0];
            let gap = (first.x + first.w + pdf.words[1].x) / 2.0;
            assert_eq!(word_at(&pdf.words, 0, gap, first.y), None);
        }
    }

    #[test]
    fn hit_testing_returns_global_indices_on_later_pages() {
        let pdf = open_pdf(SAMPLE.to_vec(), 1.0).unwrap();
        let index = pdf.pages[1].words.start;
        let word = &pdf.words[index];
        assert_eq!(
            word_at(&pdf.words, 1, word.x + word.w / 2.0, word.y + word.h / 2.0),
            Some(index)
        );
        assert_eq!(word_at(&pdf.words, pdf.pages.len(), word.x, word.y), None);
    }

    #[test]
    fn sample_text_headings_and_raster_agree() {
        let pdf = open_pdf(SAMPLE.to_vec(), 2.0).unwrap();
        let headings = detect_pdf_heading_ranges(&pdf.speech_words);
        let names: Vec<_> = headings
            .iter()
            .map(|h| super::super::tools::joined_word_text(&pdf.words[h.start..h.end]))
            .collect();
        assert!(
            names.iter().any(|name| name.contains("Introduction")),
            "{names:?}"
        );
        assert_eq!(pdf.words[0].text, "Sparse");
        let page = pdf.rasterize(0, 1.0);
        assert_eq!(page.width(), pdf.pages[0].width as usize);
        let word = &pdf.words[0];
        assert!(
            (word.y as usize..(word.y + word.h) as usize)
                .any(|y| (word.x as usize..(word.x + word.w) as usize)
                    .any(|x| page[(x, y)].r() < 128))
        );
    }
}

#[cfg(test)]
#[test]
#[ignore = "manual PDF timing, run in release mode"]
fn bench_sample_pdf() {
    use std::time::Instant;

    let mut times = Vec::new();
    for _ in 0..11 {
        let start = Instant::now();
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../renderer/samples/sample-paper.pdf"
        ))
        .unwrap();
        let pdf = open_pdf(bytes, 2.0).unwrap();
        let refs = super::references::ReferenceList::from_words(&pdf.words);
        let image = pdf.rasterize(0, 1.0);
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(refs.entries.len(), 2);
        println!("{} pages, {}x{}, {ms:.2} ms", pdf.pages.len(), image.width(), image.height());
        times.push(ms);
    }
    times.sort_by(f64::total_cmp);
    println!("Median sample PDF time: {:.2} ms", times[times.len() / 2]);
}
