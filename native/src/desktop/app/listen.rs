use super::*;

const MUTED: Color32 = Color32::from_rgb(89, 104, 100);
const SOFT: Color32 = Color32::from_rgb(226, 240, 234);

fn voice_name(label: &str) -> String {
    let (name, region) = match label.split_once('_') {
        Some(("af" | "am", name)) => (name, " · US"),
        Some(("bf" | "bm", name)) => (name, " · UK"),
        _ => (label, ""),
    };
    let mut chars = name.chars();
    let Some(initial) = chars.next() else {
        return "Default".into();
    };
    format!("{}{}{region}", initial.to_uppercase(), chars.as_str())
}

// Use the scroll viewport's current width, including any space taken by a
// scrollbar. Placing the label first keeps controls on one shared baseline.
fn setting_row(ui: &mut egui::Ui, name: &str, controls: impl FnOnce(&mut egui::Ui)) {
    ui.horizontal(|ui| {
        let label = ui.label(name);
        ui.add_space((61.0 - label.rect.width()).max(0.0));
        controls(ui);
    });
}

fn speed_row(ui: &mut egui::Ui, name: &str, value: &mut f64, bounds: (f64, f64, f64), hint: &str) {
    setting_row(ui, name, |ui| {
        let (min, max, step) = bounds;
        ui.spacing_mut().slider_width = (ui.available_width() - 62.0).max(40.0);
        ui.add(
            egui::Slider::new(value, min..=max)
                .step_by(step)
                .fixed_decimals(2)
                .suffix("×"),
        )
        .on_hover_text(hint);
    });
}

fn helper(ui: &mut egui::Ui, text: &str) {
    ui.add(egui::Label::new(egui::RichText::new(text).size(12.0).color(MUTED)).wrap());
}

impl ReaderApp {
    pub(super) fn draw_speech(&mut self, ui: &mut egui::Ui) {
        ui.spacing_mut().item_spacing.y = 8.0;
        ui.horizontal(|ui| {
            ui.heading("Read aloud");
            let width = ui.available_width().min(112.0);
            ui.add_space((ui.available_width() - width).max(0.0));
            egui::ComboBox::from_id_salt("provider")
                .width(width)
                .truncate()
                .selected_text(find_speech(&self.settings.provider).name)
                .show_ui(ui, |ui| {
                    for spec in SPEECH_PROVIDERS {
                        if ui
                            .selectable_label(self.settings.provider == spec.id, spec.name)
                            .clicked()
                        {
                            self.choose_speech_provider(spec.id);
                        }
                    }
                })
                .response
                .on_hover_text("Speech provider");
        });

        if self.settings.provider == "local" {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 4.0;
                ui.spacing_mut().button_padding.x = 4.0;
                let width = ((ui.available_width() - 8.0) / 3.0).floor();
                for engine in ["kokoro", "phonon", "pocket"] {
                    let current = self.settings.engine == engine;
                    let button = egui::Button::new(engine_name(engine)).selected(current).truncate();
                    if ui.add_sized([width, 29.0], button).clicked() && !current {
                        self.stop_reading();
                        self.settings.engine = engine.into();
                        self.settings.voice = default_voice("local", engine);
                        self.status.clear();
                    }
                }
            });
        } else if !self.speech_provider_ready() {
            helper(ui, "Configure this provider in Settings before listening.");
        }

        let mut next = self.settings.clone();
        let voices = speech_voices(&next.provider, &next.engine);
        setting_row(ui, "Voice", |ui| {
            let selected = voice_label(&next.provider, &next.engine, &next.voice);
            egui::ComboBox::from_id_salt("voice")
                .width(ui.available_width())
                .truncate()
                .selected_text(voice_name(&selected))
                .show_ui(ui, |ui| {
                    for (id, label) in voices {
                        ui.selectable_value(&mut next.voice, id.to_string(), voice_name(label))
                            .on_hover_text(id);
                    }
                });
        });
        if let Some(bounds) = crate::speech_plan::pace_range(&next.provider, &next.engine) {
            speed_row(
                ui,
                "Pace",
                &mut next.pace,
                bounds,
                "Changes how the voice speaks. Requires new audio.",
            );
        }
        speed_row(
            ui,
            "Speed",
            &mut next.speed,
            (0.5, 2.0, 0.05),
            "Adjust playback speed instantly.",
        );
        if self.has_arxiv {
            setting_row(ui, "Source", |ui| {
                ui.selectable_value(&mut next.source, "pdf".into(), "PDF");
                ui.selectable_value(&mut next.source, "arxiv".into(), "arXiv HTML")
                    .on_hover_text("Use matched HTML passages for speech while viewing the PDF.");
            });
        }
        if next.voice != self.settings.voice || next.pace != self.settings.pace || next.source != self.settings.source {
            self.stop_reading();
            self.status.clear();
        }
        if next.speed != self.settings.speed {
            self.audio.set_speed(next.speed);
        }
        self.settings = next;
        self.draw_audio_action(ui);
    }

    fn draw_audio_action(&mut self, ui: &mut egui::Ui) {
        let missing = self.missing_model();
        let active = self.generating || self.playing;
        let installing = self.setup_rx.is_some();
        let action = if active {
            "Stop reading".into()
        } else if installing {
            "Installing model…".into()
        } else if missing {
            format!("Download {}", engine_name(&self.settings.engine))
        } else {
            "Generate audio".into()
        };
        let button = egui::Button::new(egui::RichText::new(action).color(Color32::WHITE).strong()).fill(ACCENT);
        let width = ui.available_width();
        if ui
            .add_enabled_ui(active || !installing, |ui| ui.add_sized([width, 35.0], button))
            .inner
            .clicked()
        {
            if active {
                self.stop_reading();
                self.status = "Stopped".into();
            } else if missing {
                self.start_setup();
            } else {
                self.generate_audio(None);
            }
        }
        if self.generating && !self.chunks.is_empty() {
            let ready = self.chunks.iter().flatten().count();
            ui.add(
                egui::ProgressBar::new(ready as f32 / self.chunks.len() as f32)
                    .desired_width(width)
                    .fill(ACCENT)
                    .desired_height(4.0),
            );
            let state = if self.paused {
                "Paused"
            } else if self.playing {
                "Playing"
            } else {
                "Preparing"
            };
            helper(
                ui,
                &format!("{state} · {ready} of {} passages ready", self.chunks.len()),
            );
        } else if self.paused {
            helper(ui, "Paused");
        } else if !self.status.is_empty() {
            helper(ui, &self.status);
        } else if !missing && self.settings.provider == "local" {
            helper(ui, "On device · Double-click a word to start there.");
        }
    }

    pub(super) fn draw_notes(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.heading("Notes");
            let width = 78.0;
            ui.add_space((ui.available_width() - width).max(0.0));
            if ui
                .add_sized([width, 26.0], egui::Button::new("Export").frame(false))
                .on_hover_text("Export notes and highlights from all papers as Markdown and JSON")
                .clicked()
            {
                self.export_status = match write_export(&self.annotation_state, &self.paths.user_data.join("exports")) {
                    Ok(result) => format!(
                        "Exported {} notes and {} highlights.",
                        result["notes"], result["highlights"]
                    ),
                    Err(error) => error,
                };
            }
        });
        if !self.export_status.is_empty() {
            helper(ui, &self.export_status);
        }
        if composer(ui, &mut self.note_draft, "Add a private note…", "Save note") {
            let note = note_value(&self.paper_id, self.note_draft.trim());
            if let Some(items) = self.annotation_state.get_mut("notes").and_then(Value::as_array_mut) {
                items.push(note);
            } else {
                self.annotation_state["notes"] = json!([note]);
            }
            self.save_annotations();
            self.note_draft.clear();
        }
        for note in paper_notes(&self.annotation_state, &self.paper_id).into_iter().rev() {
            let body = note["body"].as_str().unwrap_or_default();
            egui::Frame::new()
                .fill(SOFT)
                .corner_radius(8)
                .inner_margin(9)
                .show(ui, |ui| {
                    ui.set_min_width(ui.available_width());
                    ui.add(egui::Label::new(body).wrap());
                });
        }
        let highlights = paper_highlights(&self.annotation_state, &self.paper_id);
        if highlights.is_empty() {
            helper(
                ui,
                "Drag across text to highlight it. Ctrl-drag a region to ask about it.",
            );
            return;
        }
        ui.separator();
        ui.strong("Highlights");
        for item in highlights {
            let id = item["id"].as_str().unwrap_or_default();
            let text = item["text"].as_str().unwrap_or_default();
            let [r, g, b] = highlight_color(item["color"].as_str().unwrap_or("yellow"));
            ui.horizontal_top(|ui| {
                let (bar, _) = ui.allocate_exact_size(Vec2::new(4.0, 24.0), Sense::hover());
                ui.painter().rect_filled(bar, 2.0, Color32::from_rgb(r, g, b));
                let selected = self.active_highlight == id;
                if ui
                    .add(egui::Button::new(text).frame(false).selected(selected).wrap())
                    .clicked()
                {
                    if !selected {
                        self.comment_draft.clear();
                        self.active_highlight = id.into();
                    }
                    if let (Some(paper), Some(start)) = (&self.paper, item["start"].as_u64()) {
                        self.scroll_to_word = paper.offsets.iter().position(|&(_, end)| end > start as usize);
                        self.follow_audio = false;
                    }
                }
            });
        }
        if !self.active_highlight.is_empty() {
            ui.strong("Comments");
            for body in highlight_comments(&self.annotation_state, &self.active_highlight) {
                ui.add(egui::Label::new(body).wrap());
            }
            if composer(
                ui,
                &mut self.comment_draft,
                "Comment on this highlight…",
                "Save comment",
            ) {
                self.save_highlight_comment();
            }
        }
    }
}

fn composer(ui: &mut egui::Ui, draft: &mut String, hint: &str, submit: &str) -> bool {
    let response = ui.add(
        egui::TextEdit::multiline(draft)
            .desired_rows(2)
            .margin(9)
            .desired_width(ui.available_width())
            .hint_text(hint),
    );
    if draft.trim().is_empty() {
        return false;
    }
    let shortcut = response.has_focus() && ui.input(|i| i.modifiers.command && i.key_pressed(egui::Key::Enter));
    ui.button(submit).on_hover_text("Cmd/Ctrl + Enter").clicked() || shortcut
}
