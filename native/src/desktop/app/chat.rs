use super::*;

const TINT: Color32 = Color32::from_rgb(227, 240, 234);
const BORDER: Color32 = Color32::from_rgb(216, 225, 219);
const MUTED: Color32 = Color32::from_rgb(91, 107, 101);
const PROMPTS: [(&str, &str); 3] = [
    ("Core idea", "What is the core idea of this paper?"),
    ("Prior work", "How does this paper differ from prior work?"),
    ("Limitations", "What are the limitations of this paper?"),
];

impl ReaderApp {
    pub(super) fn draw_chat(&mut self, ui: &mut egui::Ui) {
        // Chat requests use the saved provider, not an unsaved selection in Settings.
        let provider = self.settings_status["chat"]["provider"].as_str().unwrap_or("openai");
        let name = find_chat(provider).name;
        let configured = self.settings_status["chat"]["providers"][provider]["configured"] == true;
        let readable = self.paper.as_ref().is_some_and(|paper| !paper.speech_words.is_empty());
        let enabled = readable && configured && !self.chat_busy;
        let mut preset = None;
        let mut settings = false;

        ui.horizontal(|ui| {
            ui.heading("Ask the paper");
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                settings = ui
                    .add(
                        egui::Button::new(egui::RichText::new(name).color(ACCENT))
                            .corner_radius(14)
                            .fill(TINT),
                    )
                    .on_hover_text("Chat settings")
                    .clicked();
            });
        });
        ui.label(
            egui::RichText::new(if !readable {
                "Open a PDF with selectable text to ask questions.".to_string()
            } else if !configured {
                "Choose a chat provider in Settings to get started.".to_string()
            } else {
                format!("Questions and an excerpt of this paper go to {name}.")
            })
            .color(MUTED),
        );
        if readable && !configured && ui.button("Open chat settings").clicked() {
            settings = true;
        }
        let empty = self.chat_history.is_empty();
        let submit = egui::Panel::bottom("ask-composer")
            .frame(egui::Frame::new())
            .show_separator_line(false)
            .show(ui, |ui| {
                ui.add_space(8.0);
                if !empty {
                    ui.horizontal_wrapped(|ui| {
                        for (title, question) in PROMPTS {
                            if ui
                                .add_enabled(enabled, egui::Button::new(title))
                                .on_hover_text(question)
                                .clicked()
                            {
                                preset = Some(question);
                            }
                        }
                    });
                }
                ui.push_id(&self.paper_id, |ui| composer(ui, &mut self.chat_question, enabled))
                    .inner
            })
            .inner;
        egui::ScrollArea::vertical()
            .id_salt(("chat-history", &self.paper_id))
            .auto_shrink([false, false])
            .stick_to_bottom(!empty)
            .show(ui, |ui| {
                ui.add_space(6.0);
                if empty {
                    ui.strong("Suggested questions");
                    for (_, question) in PROMPTS {
                        let button = egui::Button::new(question)
                            .wrap()
                            .min_size(Vec2::new(ui.available_width(), 46.0))
                            .corner_radius(10)
                            .stroke(egui::Stroke::new(1.0, BORDER));
                        if ui.add_enabled(enabled, button).clicked() {
                            preset = Some(question);
                        }
                    }
                } else {
                    for (role, content) in &self.chat_history {
                        message(ui, role == "user", content);
                    }
                }
                if self.chat_busy {
                    ui.horizontal(|ui| {
                        ui.add(egui::Spinner::new().size(14.0).color(ACCENT));
                        ui.colored_label(ACCENT, "Reading the paper…");
                    });
                } else if !self.chat_note.is_empty() {
                    ui.colored_label(Color32::from_rgb(150, 65, 36), &self.chat_note);
                }
            });
        if settings {
            self.show_settings = true;
            self.show_library = false;
            self.refresh_settings_status();
        } else if let Some(question) = preset {
            let draft = std::mem::take(&mut self.chat_question);
            self.ask_paper(Some(question.into()), false);
            self.chat_question = draft;
        } else if submit {
            self.ask_paper(None, false);
        }
    }
}

fn message(ui: &mut egui::Ui, user: bool, text: &str) {
    egui::Frame::new()
        .fill(if user { TINT } else { Color32::WHITE })
        .stroke(egui::Stroke::new(1.0, BORDER))
        .corner_radius(12)
        .inner_margin(11)
        .show(ui, |ui| {
            ui.set_min_width(ui.available_width());
            ui.spacing_mut().item_spacing.y = 5.0;
            ui.horizontal(|ui| {
                ui.colored_label(
                    ACCENT,
                    egui::RichText::new(if user { "You" } else { "Answer" }).strong(),
                );
                if !user {
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if ui.small_button("Copy").on_hover_text("Copy answer").clicked() {
                            ui.ctx().copy_text(text.to_owned());
                        }
                    });
                }
            });
            ui.add(
                egui::Label::new(egui::RichText::new(text).size(14.0))
                    .wrap()
                    .selectable(true),
            );
        });
}

// Keep long drafts scrollable without pushing the Send button below the panel.
fn composer(ui: &mut egui::Ui, draft: &mut String, enabled: bool) -> bool {
    let mut submit = false;
    egui::Frame::new()
        .fill(Color32::WHITE)
        .stroke(egui::Stroke::new(1.0, BORDER))
        .corner_radius(12)
        .inner_margin(10)
        .show(ui, |ui| {
            let input = egui::ScrollArea::vertical()
                .id_salt("question")
                .max_height(ui.text_style_height(&egui::TextStyle::Body) * 3.0)
                .min_scrolled_height(0.0)
                .show(ui, |ui| {
                    ui.add(
                        egui::TextEdit::multiline(draft)
                            .desired_width(ui.available_width())
                            .frame(egui::Frame::new())
                            .desired_rows(3)
                            .return_key(egui::KeyboardShortcut::new(egui::Modifiers::SHIFT, egui::Key::Enter))
                            .hint_text("Ask about the paper…"),
                    )
                })
                .inner;
            let can_send = enabled && !draft.trim().is_empty();
            let enter = input.has_focus() && ui.input(|i| i.modifiers.is_none() && i.key_pressed(egui::Key::Enter));
            ui.horizontal(|ui| {
                ui.label(egui::RichText::new("Shift + Enter for a new line").small().color(MUTED));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let send = egui::Button::new(egui::RichText::new("Send").color(Color32::WHITE))
                        .fill(ACCENT)
                        .min_size(Vec2::new(64.0, 29.0));
                    submit = ui.add_enabled(can_send, send).clicked() || (can_send && enter);
                });
            });
            if submit {
                input.request_focus();
            }
        });
    submit
}
