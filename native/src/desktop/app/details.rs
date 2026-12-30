use super::*;
use crate::desktop::references::Reference;
use url::Url;

fn destination(reference: &Reference) -> (String, Url) {
    if let Some(url) = reference.url.as_deref().and_then(|s| Url::parse(s).ok()).filter(|url| {
        matches!(url.scheme(), "https" | "http")
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
    }) {
        return (format!("Open on {}", url.host_str().unwrap_or_default()), url);
    }
    let mut url = Url::parse("https://scholar.google.com/scholar").unwrap();
    // Keep the title in the query even for papers with a very long author list.
    let mut query = reference.text.as_str();
    if query.chars().count() > 220 {
        if let Some((_, rest)) = query
            .split_once(". ")
            .filter(|(authors, rest)| authors.len() > 100 && rest.len() > 20)
        {
            query = rest;
        }
    }
    url.query_pairs_mut()
        .append_pair("q", &query.chars().take(300).collect::<String>());
    ("Search Google Scholar".into(), url)
}

fn reference_row(ui: &mut egui::Ui, entry: &Reference) {
    ui.horizontal_wrapped(|ui| {
        ui.label(egui::RichText::new(&entry.label).strong().color(ACCENT));
        if ui.small_button("Copy").on_hover_text("Copy reference").clicked() {
            ui.ctx().copy_text(entry.text.clone());
        }
    });
    let (label, url) = destination(entry);
    ui.hyperlink_to(egui::RichText::new(label).color(ACCENT), url.as_str());
    ui.add(egui::Label::new(&entry.text).wrap().selectable(true));
}

impl ReaderApp {
    pub(super) fn draw_details(&mut self, ui: &mut egui::Ui) {
        ui.heading("Paper details");
        if let Some(details) = &self.citation {
            let title = if details.title.is_empty() {
                &self.paper_title
            } else {
                &details.title
            };
            ui.add(
                egui::Label::new(egui::RichText::new(title).strong())
                    .wrap()
                    .selectable(true),
            );
            let authors = details
                .authors
                .iter()
                .map(|author| author.name.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            if !authors.is_empty() {
                ui.add(egui::Label::new(authors).wrap());
            }
            if !details.venue.is_empty() {
                ui.label(&details.venue);
            }
            if !details.year.is_empty() && !details.venue.contains(&details.year) {
                ui.label(&details.year);
            }
            if let Some(arxiv) = &details.arxiv {
                ui.hyperlink_to(
                    format!("arXiv {}", arxiv.id),
                    format!("https://arxiv.org/abs/{}", arxiv.id),
                );
            }
        }
        ui.add_space(4.0);
        ui.separator();
        let entries = &self.references.entries;
        ui.horizontal(|ui| {
            ui.heading("References");
            ui.weak(entries.len().to_string());
        });
        if entries.is_empty() {
            ui.label("The reader couldn’t identify a bibliography in this PDF’s text layer.");
            return;
        }
        ui.add(
            egui::TextEdit::singleline(&mut self.reference_filter)
                .hint_text("Find an author, title or year")
                .desired_width(f32::INFINITY),
        );
        let query = self.reference_filter.trim().to_lowercase();
        let mut found = false;
        for (index, entry) in entries.iter().enumerate() {
            if !query.is_empty()
                && !entry.label.to_lowercase().contains(&query)
                && !entry.text.to_lowercase().contains(&query)
            {
                continue;
            }
            if found {
                ui.separator();
            }
            found = true;
            ui.push_id(index, |ui| reference_row(ui, entry));
        }
        if !found {
            ui.weak("No matching references");
        }
    }

    pub(super) fn citation_previews(
        &self,
        ui: &mut egui::Ui,
        paper: &OpenPdf,
        indices: std::ops::Range<usize>,
        rect: egui::Rect,
        fit: f32,
    ) {
        let bounds = |i: usize| {
            let word = &paper.words[i];
            egui::Rect::from_min_size(
                rect.min + Vec2::new(word.x, word.y) * fit,
                Vec2::new(word.w, word.h) * fit,
            )
        };
        let mut i = indices.start;
        while i < indices.end {
            let start = i;
            let ids = self.references.at(start);
            i += 1;
            if ids.is_empty() {
                continue;
            }
            let mut line = bounds(start);
            // One target per citation per line so the popup survives moving between words.
            while i < indices.end && self.references.at(i) == ids {
                let next = bounds(i);
                if (line.center().y - next.center().y).abs() > line.height() * 0.5
                    || next.left() < line.left()
                    || next.left() > line.right() + line.height()
                {
                    break;
                }
                line = line.union(next);
                i += 1;
            }
            if !ui.is_rect_visible(line) {
                continue;
            }
            let hover = ui.interact(
                line,
                ui.scope_id().with(("citation", &self.paper_id, start)),
                Sense::hover(),
            );
            let color = if hover.hovered() {
                ACCENT
            } else {
                ACCENT.gamma_multiply(0.45)
            };
            ui.painter()
                .line_segment([line.left_bottom(), line.right_bottom()], (1.0, color));
            if ui.input(|input| input.pointer.any_down()) && hover.hovered() {
                continue;
            }
            egui::Tooltip::for_enabled(&hover).width(340.0).gap(3.0).show(|ui| {
                ui.set_width(320.0);
                ui.spacing_mut().item_spacing.y = 6.0;
                ui.label(
                    egui::RichText::new(if ids.len() == 1 {
                        "Cited paper".into()
                    } else {
                        format!("{} cited papers", ids.len())
                    })
                    .strong(),
                );
                egui::ScrollArea::vertical()
                    .id_salt(("preview", start))
                    .max_height(256.0)
                    .show(ui, |ui| {
                        for &index in ids {
                            if let Some(entry) = self.references.entries.get(index) {
                                ui.separator();
                                ui.push_id(index, |ui| reference_row(ui, entry));
                            }
                        }
                    });
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn links_distinguish_direct_sources_from_search() {
        let mut r = Reference {
            text: "A & B #1".into(),
            label: "[1]".into(),
            url: Some("file:///private".into()),
        };
        let (_, search) = destination(&r);
        assert_eq!(search.host_str(), Some("scholar.google.com"));
        assert_eq!(search.query_pairs().next().unwrap().1, "A & B #1");
        r.url = Some("https://arxiv.org/abs/1234.56789".into());
        assert_eq!(destination(&r).1.host_str(), Some("arxiv.org"));
    }
}
