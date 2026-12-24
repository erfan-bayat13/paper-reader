use crate::speech_headings::{assign_word_lines, MeasuredWord};
use crate::speech_skip::SpeechWord;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{render, PixmapSettings, RenderCache, RenderSettings};
use hayro_interpret::font::GlyphRun;
use hayro_interpret::hayro_cmap::BfString;
use hayro_interpret::kurbo::{Affine, BezPath, Point};
use hayro_interpret::util::TransformExt;
use hayro_interpret::{
    BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps,
    InterpreterCache, InterpreterSettings, SoftMask, interpret_page,
};
use hayro_syntax::Pdf;

#[derive(Clone)]
pub struct PageImage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    pub pdf_width: f32,
    pub pdf_height: f32,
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
    pub bytes: Vec<u8>,
    pub pages: Vec<PageImage>,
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
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'_>>, _: BlendMode, _: bool, _: bool) {}
    fn draw_image(&mut self, _: Image<'_, '_>, _: ImageDrawProps<'_>) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}

    fn draw_glyph_run(&mut self, glyph_run: &GlyphRun<'_, '_>, props: DrawProps<'_>, _: &DrawMode) {
        for glyph in glyph_run.glyphs() {
            let Some(unicode) = glyph.as_unicode() else { continue };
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
            self.glyphs.push(GlyphMark {
                text,
                x: origin.x as f32 * self.scale,
                y: origin.y as f32 * self.scale,
                size,
                advance: size * 0.5,
            });
        }
    }
}

pub fn open_pdf(bytes: Vec<u8>, scale: f32) -> Result<OpenPdf, String> {
    let pdf = Pdf::new(bytes.clone()).map_err(|error| format!("Could not read the PDF: {error:?}"))?;
    let cache = RenderCache::new();
    let settings = InterpreterSettings::default();
    let render_settings = RenderSettings::default();
    let mut pages = Vec::new();
    let mut words = Vec::new();
    let scale = if scale.is_finite() && scale > 0.2 { scale } else { 1.4 };

    for (index, page) in pdf.pages().iter().enumerate() {
        let pixmap = render(
            page,
            &cache,
            &settings,
            &render_settings,
            &PixmapSettings {
                x_scale: scale,
                y_scale: scale,
                bg_color: WHITE,
            },
        );
        let mut rgba = pixmap.data_as_u8_slice().to_vec();
        unpremultiply(&mut rgba);
        pages.push(PageImage {
            width: pixmap.width() as u32,
            height: pixmap.height() as u32,
            rgba,
            pdf_width: page.render_dimensions().0,
            pdf_height: page.render_dimensions().1,
        });

        let interpret_cache = InterpreterCache::new();
        let transform = Affine::scale_non_uniform(scale as f64, scale as f64)
            * page.initial_transform(true).to_kurbo();
        let (width, height) = page.render_dimensions();
        let mut context = Context::new(
            transform,
            hayro_interpret::kurbo::Rect::new(0.0, 0.0, (width * scale) as f64, (height * scale) as f64),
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
    }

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
    Ok(OpenPdf {
        bytes,
        pages,
        words,
        speech_words,
    })
}

fn unpremultiply(rgba: &mut [u8]) {
    for pixel in rgba.chunks_exact_mut(4) {
        let alpha = pixel[3] as u16;
        if alpha == 0 {
            pixel[0] = 0;
            pixel[1] = 0;
            pixel[2] = 0;
            continue;
        }
        if alpha < 255 {
            pixel[0] = ((pixel[0] as u16 * 255) / alpha).min(255) as u8;
            pixel[1] = ((pixel[1] as u16 * 255) / alpha).min(255) as u8;
            pixel[2] = ((pixel[2] as u16 * 255) / alpha).min(255) as u8;
        }
    }
}

fn with_advances(glyphs: &[GlyphMark]) -> Vec<GlyphMark> {
    let mut glyphs = glyphs.to_vec();
    for index in 0..glyphs.len() {
        let size = glyphs[index].size;
        let advance = glyphs.get(index + 1).and_then(|next| {
            let same_line = (next.y - glyphs[index].y).abs() <= size * 0.45;
            let delta = next.x - glyphs[index].x;
            if same_line && delta > size * 0.12 && delta < size * 1.35 {
                Some(delta)
            } else {
                None
            }
        });
        glyphs[index].advance = advance.unwrap_or(size * 0.52).max(size * 0.28);
    }
    glyphs
}

fn group_words(page: usize, glyphs: &[GlyphMark]) -> Vec<PlacedWord> {
    let glyphs = with_advances(glyphs);
    let mut words = Vec::new();
    let mut current = String::new();
    let mut x0 = 0.0f32;
    let mut y0 = 0.0f32;
    let mut x1 = 0.0f32;
    let mut size = 11.0f32;
    let mut last_x = 0.0f32;
    let mut last_y = 0.0f32;
    let mut last_advance = 0.0f32;

    let flush = |words: &mut Vec<PlacedWord>, current: &mut String, x0: f32, y0: f32, x1: f32, size: f32| {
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

    for glyph in &glyphs {
        let space = glyph.text.chars().all(|ch| ch.is_whitespace());
        let new_line = !current.is_empty() && (glyph.y - last_y).abs() > size * 0.55;
        let gap = !current.is_empty() && glyph.x - (last_x + last_advance) > size * 0.18;
        if space || new_line || gap {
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
    words.iter().enumerate().find_map(|(index, word)| {
        if word.page == page && x >= word.x && x <= word.x + word.w && y >= word.y && y <= word.y + word.h {
            Some(index)
        } else {
            None
        }
    })
}
