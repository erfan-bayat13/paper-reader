mod chat;
mod details;
mod listen;
mod zoom;
use super::references::ReferenceList;
use crate::annotations::AnnotationStore;
use crate::chat::ask_paper;
use crate::desktop::audio::AudioOut;
use crate::desktop::keys::KeyBox;
use crate::desktop::paths::{runtime_paths, sample_pdf};
use crate::desktop::pdf::{open_pdf, word_at, OpenPdf};
use crate::desktop::speech::{
    persist_position, skip_by, PreparedChunk, SpeechCommand, SpeechEvent, SpeechSettings, SpeechWorker,
};
use crate::desktop::tools::{
    extract_citation_details, find_matches, highlight_color, highlight_value, joined_word_text, normalize_query,
    note_value, page_texts, paper_highlights, paper_notes, selection_range, word_offsets, words_overlapping,
    CitationDetails, SearchMatch,
};
use crate::export::write_export;
use crate::library::Library;
use crate::paths::RuntimePaths;
use crate::providers::{find_chat, find_speech, CHAT_PROVIDERS, SPEECH_PROVIDERS};
use crate::secrets::SecretStore;
use crate::speech_plan::{highlight_role, index_for_time, readable_word_count, skip_seconds};
use crate::speech_skip::body_word_count;
use crate::tts_setup::{inspect_local_speech, install_voice};
use crate::voices::KOKORO_FALLBACK_VOICES;
use eframe::egui::{self, Color32, Sense, TextureHandle, TextureOptions, Vec2};
use serde_json::{json, Value};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

pub fn run() -> Result<(), String> {
    let paths = runtime_paths();
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1440.0, 900.0])
            .with_min_inner_size([960.0, 640.0])
            .with_title("Paper Reader"),
        ..Default::default()
    };
    eframe::run_native(
        "Paper Reader",
        options,
        Box::new(move |cc| Ok(Box::new(ReaderApp::new(cc, paths)))),
    )
    .map_err(|error| error.to_string())
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Sidebar {
    Listen,
    Ask,
    Details,
}

enum SetupEvent {
    Progress(String),
    Finished(Result<Value, String>),
}

struct ReaderApp {
    paths: RuntimePaths,
    library: Library,
    secrets: SecretStore,
    keys: KeyBox,
    runtime: tokio::runtime::Runtime,
    speech: SpeechWorker,
    audio: AudioOut,
    paper: Option<OpenPdf>,
    textures: std::collections::HashMap<usize, (u32, TextureHandle)>,
    paper_id: String,
    paper_title: String,
    has_arxiv: bool,
    status: String,
    generating: bool,
    playing: bool,
    paused: bool,
    chunks: Vec<Option<PreparedChunk>>,
    pending_start: Option<(usize, f64, Option<usize>)>,
    chunk_index: usize,
    active_word: i32,
    follow_audio: bool,
    settings: SpeechSettings,
    show_library: bool,
    show_settings: bool,
    library_papers: Vec<Value>,
    arxiv_input: String,
    settings_status: Value,
    key_drafts: [String; 4],
    chat_question: String,
    chat_answer: String,
    chat_history: Vec<(String, String)>,
    chat_note: String,
    chat_busy: bool,
    chat_rx: Option<Receiver<Result<String, String>>>,
    chat_provider: String,
    chat_endpoint: String,
    chat_model: String,
    speech_endpoint: String,
    custom_voice: String,
    zoom: f32,
    view: zoom::View,
    page: usize,
    page_draft: String,
    scroll_to_page: Option<usize>,
    comment_draft: String,
    active_highlight: String,
    region: Option<(usize, f32, f32, f32, f32)>,
    region_text: String,
    explain_id: String,
    speech_status: Value,
    setup_rx: Option<Receiver<SetupEvent>>,
    scale: f32,
    annotations: AnnotationStore,
    annotation_state: Value,
    sidebar: Sidebar,
    references: ReferenceList,
    reference_filter: String,
    reveal_notes: bool,
    note_draft: String,
    export_status: String,
    search_query: String,
    search_matches: Vec<SearchMatch>,
    search_index: usize,
    search_words: Vec<usize>,
    selection: Option<(usize, usize)>,
    highlight_color_name: String,
    citation: Option<CitationDetails>,
    scroll_to_word: Option<usize>,
}

impl ReaderApp {
    fn new(cc: &eframe::CreationContext<'_>, paths: RuntimePaths) -> Self {
        cc.egui_ctx.options_mut(|options| options.zoom_with_keyboard = false);
        install_typography(&cc.egui_ctx);
        let mut visuals = egui::Visuals::light();
        visuals.panel_fill = Color32::from_rgb(250, 250, 248);
        visuals.extreme_bg_color = Color32::WHITE;
        visuals.selection.bg_fill = Color32::from_rgb(218, 237, 232);
        visuals.selection.stroke = egui::Stroke::new(1.0, ACCENT);
        let widgets = &mut visuals.widgets;
        widgets.inactive.weak_bg_fill = Color32::from_rgb(251, 252, 255);
        widgets.hovered.weak_bg_fill = Color32::from_rgb(222, 237, 231);
        for state in [
            &mut widgets.noninteractive,
            &mut widgets.inactive,
            &mut widgets.hovered,
            &mut widgets.active,
        ] {
            state.corner_radius = 8.into();
            state.bg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(218, 222, 219));
            state.fg_stroke.color = Color32::from_rgb(42, 52, 52);
        }
        cc.egui_ctx.set_visuals(visuals);
        cc.egui_ctx.global_style_mut(|style| {
            style.spacing.item_spacing = Vec2::new(7.0, 9.0);
            style.spacing.button_padding = Vec2::new(8.0, 5.0);
            style.text_styles.insert(
                egui::TextStyle::Heading,
                egui::FontId::new(22.0, egui::FontFamily::Name("Reader serif".into())),
            );
            style.spacing.interact_size.y = 27.0;
        });
        let keys = KeyBox::new(&paths.user_data);
        let runtime = tokio::runtime::Runtime::new().expect("runtime");
        let annotation_path = paths.user_data.join("annotations.json");
        let mut app = Self {
            library: Library::new(&paths.user_data),
            secrets: SecretStore::new(paths.user_data.join("provider-secrets.json")),
            keys,
            speech: SpeechWorker::start(paths.clone()),
            audio: AudioOut::new(),
            runtime,
            paths,
            paper: None,
            textures: Default::default(),
            paper_id: "sample".into(),
            paper_title: "Sample paper".into(),
            has_arxiv: false,
            status: String::new(),
            generating: false,
            playing: false,
            paused: false,
            chunks: Vec::new(),
            pending_start: None,
            chunk_index: 0,
            active_word: -1,
            follow_audio: true,
            settings: SpeechSettings::local_kokoro(),
            show_library: false,
            show_settings: false,
            library_papers: Vec::new(),
            arxiv_input: String::new(),
            settings_status: json!({}),
            key_drafts: Default::default(),
            chat_question: String::new(),
            chat_answer: String::new(),
            chat_history: Vec::new(),
            chat_note: String::new(),
            chat_busy: false,
            chat_rx: None,
            chat_provider: "openai".into(),
            chat_endpoint: String::new(),
            chat_model: String::new(),
            speech_endpoint: String::new(),
            custom_voice: String::new(),
            zoom: 1.0,
            view: zoom::View::default(),
            page: 0,
            page_draft: "1".into(),
            scroll_to_page: None,
            comment_draft: String::new(),
            active_highlight: String::new(),
            region: None,
            region_text: String::new(),
            explain_id: String::new(),
            speech_status: json!({}),
            setup_rx: None,
            scale: 2.0,
            annotations: AnnotationStore::new(annotation_path),
            annotation_state: json!({ "notes": [], "highlights": [] }),
            sidebar: Sidebar::Listen,
            references: ReferenceList::default(),
            reference_filter: String::new(),
            reveal_notes: false,
            note_draft: String::new(),
            export_status: String::new(),
            search_query: String::new(),
            search_matches: Vec::new(),
            search_index: 0,
            search_words: Vec::new(),
            selection: None,
            highlight_color_name: "yellow".into(),
            citation: None,
            scroll_to_word: None,
        };
        app.annotation_state = app.annotations.load();
        app.refresh_library();
        app.refresh_speech_status();
        app.refresh_settings_status();
        app.apply_saved_providers();
        let sample = sample_pdf(&app.paths);
        if let Ok(bytes) = std::fs::read(&sample) {
            app.open_bytes(
                bytes,
                "sample".into(),
                "Sparse Retrieval for Scientific Papers".into(),
                false,
            );
        } else {
            app.status = "The sample paper is missing.".into();
        }
        app
    }

    fn open_bytes(&mut self, bytes: Vec<u8>, paper_id: String, title: String, has_arxiv: bool) {
        match open_pdf(bytes, self.scale) {
            Ok(paper) => {
                self.stop_reading();
                self.chat_rx = None;
                self.chat_busy = false;
                self.chat_history.clear();
                self.chat_question.clear();
                self.chat_answer.clear();
                self.chat_note.clear();
                self.explain_id.clear();
                self.region = None;
                self.region_text.clear();
                self.active_highlight.clear();
                self.comment_draft.clear();
                self.note_draft.clear();
                self.export_status.clear();
                self.search_query.clear();
                self.scroll_to_word = None;
                self.references = ReferenceList::from_words(&paper.words);
                self.reference_filter.clear();
                self.reveal_notes = false;
                self.sidebar = Sidebar::Listen;
                self.paper = Some(paper);
                self.view = zoom::View::default();
                self.go_page(0);
                self.follow_audio = true;
                self.textures.clear();
                self.paper_id = paper_id;
                self.paper_title = title;
                self.has_arxiv = has_arxiv;
                self.settings.source = if has_arxiv { "arxiv" } else { "pdf" }.into();
                self.status.clear();
                self.active_word = -1;
                self.selection = None;
                self.search_matches.clear();
                self.search_words.clear();
                self.search_index = 0;
                self.refresh_citation();
            }
            Err(error) => self.status = error,
        }
    }

    fn refresh_citation(&mut self) {
        let Some(paper) = self.paper.as_ref() else {
            self.citation = None;
            return;
        };
        // Keep venue and arXiv metadata from cited papers out of the cover record.
        let first = &paper.words[..paper.pages.first().map_or(0, |p| p.words.end)];
        let mut citation = extract_citation_details(&page_texts(first, 1));
        if (1..=45).contains(&paper.skipped.start) {
            citation.title = joined_word_text(&paper.words[..paper.skipped.start]);
        }
        self.citation = Some(citation);
    }

    fn save_annotations(&mut self) {
        self.annotation_state = self.annotations.save(&self.annotation_state);
    }

    fn run_search(&mut self) {
        let Some(paper) = self.paper.as_ref() else { return };
        let text = joined_word_text(&paper.words);
        let query = normalize_query(&self.search_query);
        self.search_matches = if query.is_empty() {
            Vec::new()
        } else {
            find_matches(&text, &query)
        };
        let offsets = word_offsets(&paper.words);
        self.search_words.clear();
        if let Some(found) = self
            .search_matches
            .get(self.search_index.min(self.search_matches.len().saturating_sub(1)))
        {
            self.search_words = words_overlapping(&offsets, found.start, found.end);
            self.scroll_to_word = self.search_words.first().copied();
            self.follow_audio = false;
            if let Some(index) = self.scroll_to_word {
                if let Some(word) = paper.words.get(index) {
                    self.page = word.page;
                    self.page_draft = (word.page + 1).to_string();
                }
            }
        }
        if self.search_index >= self.search_matches.len() {
            self.search_index = 0;
        }
    }

    fn step_search(&mut self, delta: isize) {
        if self.search_matches.is_empty() {
            return;
        }
        let len = self.search_matches.len() as isize;
        let next = (self.search_index as isize + delta).rem_euclid(len) as usize;
        self.search_index = next;
        self.run_search();
    }

    fn save_selection_highlight(&mut self) {
        let Some((start, end)) = self.selection else { return };
        let Some(paper) = self.paper.as_ref() else { return };
        let Some((text, from, to)) = selection_range(&paper.words, start, end) else {
            return;
        };
        let highlight = highlight_value(&self.paper_id, &text, from, to, &self.highlight_color_name);
        if let Some(items) = self
            .annotation_state
            .get_mut("highlights")
            .and_then(|value| value.as_array_mut())
        {
            items.push(highlight);
        } else {
            self.annotation_state["highlights"] = json!([highlight]);
        }
        self.save_annotations();
        self.selection = None;
        self.status = "Highlight saved.".into();
    }

    fn refresh_library(&mut self) {
        self.library_papers = self.library.list();
    }

    fn refresh_speech_status(&mut self) {
        self.speech_status = self.runtime.block_on(inspect_local_speech(&self.paths));
    }

    fn load_secrets(&self) -> Result<Value, String> {
        let keys = &self.keys;
        self.runtime.block_on(self.secrets.load(
            |plain| {
                let keys = keys;
                async move { keys.encrypt(&plain) }
            },
            |encoded| {
                let keys = keys;
                async move { keys.decrypt(&encoded) }
            },
        ))
    }

    fn refresh_settings_status(&mut self) {
        // Provider badges need only the presence of a saved credential.
        // Never unlock credentials to draw the window or the settings panel.
        self.settings_status = self
            .runtime
            .block_on(self.secrets.public_status(
                |_| async { Err("Settings inspection is read-only".into()) },
                |_| async { Ok("present".into()) },
            ))
            .unwrap_or_else(|error| {
                self.status = error;
                json!({})
            });
    }

    fn missing_model(&self) -> bool {
        self.settings.provider == "local"
            && !self.speech_status["engines"].as_array().is_some_and(|engines| {
                engines
                    .iter()
                    .any(|e| e["id"] == self.settings.engine && e["available"] == true)
            })
    }

    fn generate_audio(&mut self, jump: Option<usize>) {
        if self.generating && jump.is_none() {
            return;
        }
        if self.missing_model() {
            self.status = format!(
                "Download {} before generating audio.",
                engine_name(&self.settings.engine)
            );
            return;
        }
        if self.settings.provider != "local" && !self.speech_provider_ready() {
            self.status = "Add this speech key in Settings.".into();
            return;
        }
        let Some(paper) = self.paper.as_ref() else {
            self.status = "Open a paper first.".into();
            return;
        };
        let secrets = if self.settings.provider == "local" {
            json!({ "tts": { "provider": "local" } })
        } else {
            match self.load_secrets() {
                Ok(value) => value,
                Err(error) => {
                    self.status = error;
                    return;
                }
            }
        };
        let words = paper.speech_words.clone();
        let arxiv_text = if self.settings.source == "arxiv" && self.has_arxiv {
            self.library.read_tts_text(&self.paper_id)
        } else {
            String::new()
        };
        let arxiv_headings = if self.settings.source == "arxiv" && self.has_arxiv {
            self.runtime.block_on(self.library.read_tts_headings(&self.paper_id))
        } else {
            Vec::new()
        };
        self.stop_reading();
        self.follow_audio = true;
        self.generating = true;
        self.status = "Generating audio".into();
        self.speech.submit(SpeechCommand::Prepare {
            paper_id: self.paper_id.clone(),
            words,
            settings: self.settings.clone(),
            secrets,
            arxiv_text,
            arxiv_headings,
            jump,
        });
    }

    fn jump_to(&mut self, word_index: usize) {
        let Some(paper) = self.paper.as_ref() else { return };
        let readable = readable_word_count(0, body_word_count(&paper.speech_words), paper.speech_words.len());
        if word_index >= readable {
            return;
        }
        if let Some(chunk) = self.chunks.iter().position(|chunk| {
            chunk
                .as_ref()
                .map(|item| word_index >= item.range.start && word_index < item.range.end)
                .unwrap_or(false)
        }) {
            if let Some(prepared) = self.chunks.get(chunk).and_then(|item| item.as_ref()) {
                let offset = crate::speech_plan::offset_for_word(&prepared.timings, word_index);
                self.follow_audio = true;
                self.pending_start = None;
                self.play_chunk(chunk, offset);
                return;
            }
        }
        self.generate_audio(Some(word_index));
    }

    fn play_chunk(&mut self, index: usize, offset: f64) {
        let Some(chunk) = self.chunks.get(index).and_then(|item| item.as_ref()) else {
            return;
        };
        let offset = offset.min((chunk.duration - 0.01).max(0.0));
        if let Err(error) = self
            .audio
            .play(chunk.wav.clone(), offset, self.settings.speed, chunk.duration)
        {
            self.stop_reading();
            self.status = error;
            return;
        }
        self.chunk_index = index;
        self.playing = true;
        self.paused = false;
        self.active_word = index_for_time(&chunk.timings, offset);
        if !self.generating {
            self.status = engine_label(&chunk.engine, &self.settings.source, &chunk.timing);
        }
    }

    fn pause(&mut self) {
        if !self.playing || self.paused {
            return;
        }
        self.audio.pause();
        self.paused = true;
        self.status = "Paused".into();
        self.save_place(false);
    }

    fn resume(&mut self) {
        if !self.paused {
            return;
        }
        self.audio.resume();
        self.paused = false;
        self.playing = true;
        if self.generating {
            self.status = "Generating audio".into();
        } else {
            self.status = "Reading".into();
        }
    }

    fn stop_reading(&mut self) {
        if self.playing {
            self.save_place(false);
        }
        self.speech.cancel();
        self.pending_start = None;
        self.chunks.clear();
        self.chunk_index = 0;
        self.active_word = -1;
        self.audio.stop();
        self.playing = false;
        self.paused = false;
        self.generating = false;
    }

    fn save_place(&self, finished: bool) {
        let settings = self.settings.to_json("");
        persist_position(
            &self.paths,
            &self.paper_id,
            self.active_word.max(0) as usize,
            self.chunk_index,
            self.audio.position(),
            finished,
            &settings,
        );
    }

    fn poll_speech(&mut self) {
        loop {
            let event = match self.speech.rx.try_recv() {
                Ok(event) => event,
                Err(mpsc::TryRecvError::Disconnected) if self.generating => {
                    self.generating = false;
                    self.status = "Speech generation stopped unexpectedly.".into();
                    self.speech = SpeechWorker::start(self.paths.clone());
                    break;
                }
                Err(_) => break,
            };
            match event {
                SpeechEvent::Status(text) => {
                    if !self.paused {
                        self.status = text;
                    }
                }
                SpeechEvent::Plan {
                    count,
                    source,
                    start,
                    offset,
                    jump,
                } => {
                    self.chunks = vec![None; count];
                    self.settings.source = source;
                    self.pending_start = Some((start, offset, jump));
                }
                SpeechEvent::Chunk { index, chunk } => {
                    self.chunks[index] = Some(chunk);
                    if let Some((start, offset, jump)) = self.pending_start {
                        if index == start {
                            self.pending_start = None;
                            let offset = jump
                                .map(|word| {
                                    crate::speech_plan::offset_for_word(
                                        &self.chunks[index].as_ref().unwrap().timings,
                                        word,
                                    )
                                })
                                .unwrap_or(offset);
                            self.play_chunk(index, offset);
                        }
                    }
                }
                SpeechEvent::Done => {
                    self.generating = false;
                    if self.playing && !self.paused {
                        if let Some(chunk) = self.chunks.get(self.chunk_index).and_then(|item| item.as_ref()) {
                            self.status = engine_label(&chunk.engine, &self.settings.source, &chunk.timing);
                        }
                    } else if !self.playing && !self.paused {
                        self.status = "Audio ready".into();
                    }
                }
                SpeechEvent::Failed(error) => {
                    self.generating = false;
                    self.status = error;
                }
            }
        }
        while let Some(rx) = self.setup_rx.as_ref() {
            match rx.try_recv() {
                Ok(SetupEvent::Progress(message)) => self.status = message,
                Ok(SetupEvent::Finished(result)) => {
                    self.setup_rx = None;
                    match result {
                        Ok(status) => {
                            self.speech_status = status;
                            self.status = "Local speech is ready".into();
                        }
                        Err(error) => self.status = format!("Could not set up speech: {error}"),
                    }
                }
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.setup_rx = None;
                    self.status = "Model setup stopped unexpectedly. Try downloading again.".into();
                }
            }
        }
    }

    fn advance_chunk(&mut self) {
        let next = self.chunk_index + 1;
        if next >= self.chunks.len() {
            self.playing = false;
            self.paused = false;
            self.audio.stop();
            self.save_place(true);
            self.active_word = -1;
            self.status = "Audio ready".into();
            return;
        }
        if self.chunks[next].is_some() {
            self.play_chunk(next, 0.0);
        } else if self.generating {
            self.status = "Generating audio".into();
        } else {
            self.playing = false;
            self.audio.stop();
        }
    }

    fn tick_playback(&mut self) {
        if !self.playing || self.paused {
            return;
        }
        if let Some(chunk) = self.chunks.get(self.chunk_index).and_then(|item| item.as_ref()) {
            self.active_word = index_for_time(&chunk.timings, self.audio.position());
        }
        if self.audio.ended() {
            self.advance_chunk();
        }
    }
}

impl Drop for ReaderApp {
    fn drop(&mut self) {
        self.stop_reading();
    }
}

impl eframe::App for ReaderApp {
    fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.poll_speech();
        self.poll_chat();
        self.tick_playback();
        if self.playing && !self.paused || self.generating || self.chat_busy || self.setup_rx.is_some() {
            ctx.request_repaint_after(Duration::from_millis(if self.playing && !self.paused {
                16
            } else {
                80
            }));
        }
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        egui::Panel::top("titlebar")
            .frame(
                egui::Frame::new()
                    .fill(Color32::WHITE)
                    .inner_margin(egui::Margin::symmetric(16, 10)),
            )
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.heading(egui::RichText::new("Paper Reader").color(ACCENT));
                    ui.add_space(12.0);
                    if ui.selectable_label(self.show_library, "Library").clicked() {
                        self.show_library = !self.show_library;
                        self.show_settings = false;
                    }
                    if ui.selectable_label(self.show_settings, "Settings").clicked() {
                        self.show_settings = !self.show_settings;
                        self.show_library = false;
                        self.refresh_settings_status();
                    }
                    ui.separator();
                    ui.add(egui::Label::new(egui::RichText::new(&self.paper_title).strong()).truncate());
                });
            });

        egui::Panel::right("speech")
            .resizable(false)
            .exact_size(326.0)
            .frame(
                egui::Frame::new()
                    .fill(Color32::from_rgb(251, 251, 249))
                    .inner_margin(16),
            )
            .show(ui, |ui| {
                let width = ui.available_width();
                ui.set_clip_rect(ui.clip_rect().intersect(ui.max_rect().expand(2.0)));
                ui.columns(3, |columns| {
                    for (column, (tab, title)) in columns.iter_mut().zip([
                        (Sidebar::Listen, "Listen"),
                        (Sidebar::Ask, "Ask"),
                        (Sidebar::Details, "Details"),
                    ]) {
                        let selected = self.sidebar == tab;
                        let button = egui::Button::new(egui::RichText::new(title).strong())
                            .selected(selected)
                            .frame(selected);
                        if column.add_sized([column.available_width(), 31.0], button).clicked() {
                            self.sidebar = tab;
                        }
                    }
                });
                ui.separator();
                if self.sidebar == Sidebar::Ask {
                    self.draw_chat(ui);
                    return;
                }
                egui::ScrollArea::vertical()
                    .id_salt(("sidebar", &self.paper_id, self.sidebar as u8))
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        ui.set_width((width - 10.0).min(ui.available_width()));
                        ui.add_space(4.0);
                        if self.sidebar == Sidebar::Listen {
                            self.draw_speech(ui);
                            ui.separator();
                            if std::mem::take(&mut self.reveal_notes) {
                                ui.scroll_to_cursor(Some(egui::Align::Min));
                            }
                            self.draw_notes(ui);
                        } else {
                            self.draw_details(ui);
                        }
                    });
            });
        self.draw_library(ui);
        self.draw_document(ui);
    }
}

impl ReaderApp {
    fn draw_library(&mut self, ui: &mut egui::Ui) {
        if self.show_library {
            egui::Panel::left("library")
                .exact_size(244.0)
                .frame(egui::Frame::new().fill(Color32::WHITE).inner_margin(14))
                .show(ui, |ui| {
                    egui::ScrollArea::vertical().id_salt("library-list").show(ui, |ui| {
                        ui.heading("Library");
                        if ui.button("Import PDF").clicked() {
                            self.import_pdf();
                        }
                        ui.horizontal(|ui| {
                            ui.add(
                                egui::TextEdit::singleline(&mut self.arxiv_input)
                                    .desired_width(115.0)
                                    .hint_text("arXiv ID or URL"),
                            );
                            if ui.button("Open arXiv").clicked() {
                                self.import_arxiv();
                            }
                        });
                        if self.library_papers.is_empty() {
                            ui.label("No papers yet");
                        }
                        ui.separator();
                        let papers = self.library_papers.clone();
                        for paper in papers {
                            let title = paper.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
                            if ui.selectable_label(paper["id"] == self.paper_id, title).clicked() {
                                self.open_library_paper(&paper);
                            }
                        }
                    });
                });
        }
    }

    fn draw_document(&mut self, ui: &mut egui::Ui) {
        egui::CentralPanel::default()
            .frame(
                egui::Frame::new()
                    .fill(Color32::from_rgb(232, 233, 230))
                    .inner_margin(12),
            )
            .show(ui, |ui| {
                if self.show_settings {
                    egui::ScrollArea::vertical()
                        .id_salt("settings")
                        .show(ui, |ui| self.draw_settings(ui));
                    return;
                }
                let mut page_field_busy = false;
                ui.horizontal_wrapped(|ui| {
                    ui.spacing_mut().item_spacing.x = 4.0;
                    let search = ui.add(
                        egui::TextEdit::singleline(&mut self.search_query)
                            .desired_width(138.0)
                            .hint_text("Search the paper"),
                    );
                    if search.changed() {
                        self.search_index = 0;
                        self.run_search();
                    }
                    if !self.search_query.trim().is_empty() {
                        if self.search_matches.is_empty() {
                            ui.weak("No matches");
                        } else {
                            if ui.button("↑").on_hover_text("Previous match").clicked() {
                                self.step_search(-1);
                            }
                            ui.label(format!("{}/{}", self.search_index + 1, self.search_matches.len()));
                            if ui.button("↓").on_hover_text("Next match").clicked() {
                                self.step_search(1);
                            }
                        }
                    }
                    ui.separator();
                    if ui.button("−").on_hover_text("Zoom out (Cmd/Ctrl −)").clicked() {
                        self.zoom -= 0.1;
                    }
                    ui.label(format!("{:.0}%", self.zoom * 100.0));
                    if ui.button("+").on_hover_text("Zoom in (Cmd/Ctrl +)").clicked() {
                        self.zoom += 0.1;
                    }
                    if ui
                        .button("Fit width")
                        .on_hover_text("Reset zoom (Cmd/Ctrl 0)")
                        .clicked()
                    {
                        self.zoom = 1.0;
                    }
                    if ui.button("‹").clicked() {
                        self.go_page(self.page.saturating_sub(1));
                    }
                    let pages = self.paper.as_ref().map(|paper| paper.pages.len()).unwrap_or(0);
                    let page_edit = ui.add(egui::TextEdit::singleline(&mut self.page_draft).desired_width(36.0));
                    page_field_busy = page_edit.has_focus();
                    let page_enter = ui.input(|input| {
                        input.key_pressed(egui::Key::Enter)
                            || input.events.iter().any(|event| {
                                matches!(
                                    event,
                                    egui::Event::Key {
                                        key: egui::Key::Enter,
                                        pressed: true,
                                        ..
                                    }
                                )
                            })
                    });
                    if page_edit.lost_focus() || (page_enter && page_edit.has_focus()) {
                        if let Ok(number) = self.page_draft.trim().parse::<usize>() {
                            self.go_page(number.saturating_sub(1));
                        } else {
                            self.page_draft = (self.page + 1).to_string();
                        }
                    }
                    ui.label(format!("/ {}", pages.max(1)));
                    if ui.button("›").clicked() {
                        self.go_page(self.page + 1);
                    }
                    ui.checkbox(&mut self.follow_audio, "Follow audio")
                        .on_hover_text("Keep the spoken word visible. Scroll manually to turn this off.");
                });
                if self.selection.is_some() {
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Highlight");
                        for (name, label) in [
                            ("yellow", "Yellow"),
                            ("green", "Green"),
                            ("blue", "Blue"),
                            ("pink", "Pink"),
                        ] {
                            let [r, g, b] = highlight_color(name);
                            if ui
                                .add(egui::Button::new(label).fill(Color32::from_rgb(r, g, b)))
                                .clicked()
                            {
                                self.highlight_color_name = name.into();
                                self.save_selection_highlight();
                            }
                        }
                        if ui.button("Clear").clicked() {
                            self.selection = None;
                        }
                    });
                }
                if self.region.is_some() {
                    ui.horizontal(|ui| {
                        if ui.button("Explain").clicked() {
                            self.explain_region();
                        }
                        if !self.region_text.is_empty() {
                            ui.label(&self.region_text);
                        }
                    });
                }
                let viewport = ui.available_rect_before_wrap();
                self.transport(ui.ctx(), viewport.center_bottom() - Vec2::new(0.0, 18.0));
                let (width, offset) = self.zoom_input(ui, viewport);
                let mut area = egui::ScrollArea::both()
                    .id_salt(("paper-pages", &self.paper_id))
                    .auto_shrink([false, false]);
                if let Some(offset) = offset {
                    area = area.scroll_offset(offset);
                }
                let output = area.show(ui, |ui| {
                    ui.spacing_mut().item_spacing.y = 0.0;
                    let Some(paper) = self.paper.as_ref() else {
                        ui.label("Open a paper to read.");
                        return;
                    };
                    let words = &paper.words;
                    let offsets = &paper.offsets;
                    let clip = ui.clip_rect();
                    if ui.rect_contains_pointer(clip) && ui.input(|i| i.smooth_scroll_delta != Vec2::ZERO) {
                        self.follow_audio = false;
                    }
                    let mut visible_page = self.page;
                    let mut visible_area = 0.0_f32;
                    let saved = paper_highlights(&self.annotation_state, &self.paper_id)
                        .into_iter()
                        .filter_map(|item| {
                            let start = item.get("start").and_then(|value| value.as_u64())? as usize;
                            let end = item.get("end").and_then(|value| value.as_u64())? as usize;
                            let color = item
                                .get("color")
                                .and_then(|value| value.as_str())
                                .unwrap_or("yellow")
                                .to_string();
                            let id = item
                                .get("id")
                                .and_then(|value| value.as_str())
                                .unwrap_or("")
                                .to_string();
                            Some((words_overlapping(offsets, start, end), color, id))
                        })
                        .collect::<Vec<_>>();
                    let mut jump = None;
                    let mut drag_word = None;
                    let mut clicked_word = None;
                    let ctrl = ui.input(|input| input.modifiers.ctrl);
                    let pointer_down = ui.input(|input| input.pointer.primary_down());
                    let pointer_pressed = ui.input(|input| input.pointer.primary_pressed());
                    let pointer_pos = ui.input(|input| {
                        input
                            .pointer
                            .interact_pos()
                            .or_else(|| input.pointer.hover_pos())
                            .or_else(|| input.pointer.latest_pos())
                    });
                    for (page_index, page) in paper.pages.iter().enumerate() {
                        let fit = width / page.width;
                        let size = Vec2::new(page.width, page.height) * fit;
                        let (rect, response) = ui.allocate_exact_size(size, Sense::click_and_drag());
                        ui.add_space(zoom::PAGE_GAP);
                        if self.scroll_to_page == Some(page_index) {
                            ui.scroll_to_rect(rect, Some(egui::Align::Min));
                        }
                        if let Some(target) = self.scroll_to_word {
                            if words.get(target).map(|word| word.page) == Some(page_index) {
                                let word = &words[target];
                                let word_rect = egui::Rect::from_min_size(
                                    rect.left_top() + Vec2::new(word.x * fit, word.y * fit),
                                    Vec2::new(word.w * fit, word.h * fit),
                                );
                                ui.scroll_to_rect(word_rect, Some(egui::Align::Center));
                            }
                        }
                        if self.follow_audio
                            && self.playing
                            && !self.paused
                            && self.active_word >= 0
                            && page.words.contains(&(self.active_word as usize))
                            && self.scroll_to_page.is_none()
                            && self.scroll_to_word.is_none()
                        {
                            let word = &words[self.active_word as usize];
                            let target = egui::Rect::from_min_size(
                                rect.left_top() + Vec2::new(word.x, word.y) * fit,
                                Vec2::new(word.w, word.h) * fit,
                            );
                            if target.top() < clip.top()
                                || target.bottom() > clip.bottom() - 85.0
                                || target.right() < clip.left()
                                || target.left() > clip.right()
                            {
                                ui.scroll_to_rect(target, Some(egui::Align::Center));
                            }
                        }
                        let shown = rect.intersect(clip);
                        if !shown.is_positive() {
                            self.textures.remove(&page_index);
                            continue;
                        }
                        let longest = page.width.max(page.height);
                        let limit = ui.ctx().input(|i| i.max_texture_side).min(4096) as f32;
                        let density = ((fit * ui.ctx().pixels_per_point() * 4.0).ceil() / 4.0).min(limit / longest);
                        let key = density.to_bits();
                        if self.textures.get(&page_index).map(|t| t.0) != Some(key) {
                            let image = paper.rasterize(page_index, density);
                            let handle =
                                ui.ctx()
                                    .load_texture(format!("pdf-{page_index}"), image, TextureOptions::LINEAR);
                            self.textures.insert(page_index, (key, handle));
                        }
                        ui.painter().image(
                            self.textures[&page_index].1.id(),
                            rect,
                            egui::Rect::from_min_max(egui::Pos2::ZERO, egui::pos2(1.0, 1.0)),
                            Color32::WHITE,
                        );
                        {
                            let area = shown.width() * shown.height();
                            if area > visible_area {
                                visible_area = area;
                                visible_page = page_index;
                            }
                        }
                        let point =
                            |pointer: egui::Pos2| ((pointer.x - rect.left()) / fit, (pointer.y - rect.top()) / fit);
                        if ctrl {
                            if let (Some(pointer), true) = (pointer_pos, pointer_down) {
                                let on_page = rect.contains(pointer);
                                let continuing = matches!(self.region, Some((page, _, _, _, _)) if page == page_index);
                                if on_page || continuing {
                                    let (x, y) = point(pointer);
                                    if pointer_pressed && on_page {
                                        self.region = Some((page_index, x, y, x, y));
                                        self.region_text.clear();
                                    } else if continuing {
                                        if let Some((page, x0, y0, _, _)) = self.region {
                                            self.region = Some((page, x0, y0, x, y));
                                        }
                                    }
                                }
                            }
                        } else if let Some(pointer) = response.interact_pointer_pos() {
                            let (x, y) = point(pointer);
                            if response.drag_started() {
                                self.selection = ui
                                    .input(|i| i.pointer.press_origin())
                                    .map(point)
                                    .and_then(|(x, y)| word_at(words, page_index, x, y))
                                    .map(|index| (index, index));
                            }
                            if response.double_clicked() {
                                if let Some(index) = word_at(words, page_index, x, y) {
                                    jump = Some(index);
                                }
                            } else if response.dragged() || response.drag_started() {
                                if let Some(index) = word_at(words, page_index, x, y) {
                                    drag_word = Some(index);
                                }
                            } else if response.clicked() {
                                clicked_word = word_at(words, page_index, x, y);
                            }
                        }
                        let painter = ui.painter_at(rect);
                        self.citation_previews(ui, paper, page.words.clone(), rect, fit);
                        let paint_word = |index: usize, color: Color32| {
                            let word = &words[index];
                            if word.page != page_index {
                                return;
                            }
                            painter.rect_filled(
                                egui::Rect::from_min_size(
                                    rect.left_top() + Vec2::new(word.x * fit, word.y * fit),
                                    Vec2::new(word.w * fit, word.h * fit),
                                ),
                                2.0,
                                color,
                            );
                        };
                        for (indices, color_name, _) in &saved {
                            let [r, g, b] = highlight_color(color_name);
                            for index in indices {
                                paint_word(*index, Color32::from_rgba_unmultiplied(r, g, b, 110));
                            }
                        }
                        for index in &self.search_words {
                            paint_word(*index, Color32::from_rgba_unmultiplied(120, 190, 255, 120));
                        }
                        if let Some((start, end)) = self.selection {
                            let from = start.min(end);
                            let to = start.max(end);
                            for index in from..=to {
                                paint_word(index, Color32::from_rgba_unmultiplied(180, 180, 255, 90));
                            }
                        }
                        for index in page.words.clone() {
                            if self.active_word < 0 {
                                break;
                            }
                            if paper.skipped.contains(&index) {
                                continue;
                            }
                            let role = highlight_role(index, self.active_word);
                            if role == "active" {
                                paint_word(index, Color32::from_rgba_unmultiplied(255, 204, 0, 122));
                            } else if role == "read" {
                                paint_word(index, Color32::from_rgba_unmultiplied(255, 230, 140, 70));
                            }
                        }
                        if let Some((page, x0, y0, x1, y1)) = self.region {
                            if page == page_index {
                                let left = x0.min(x1);
                                let top = y0.min(y1);
                                painter.rect_stroke(
                                    egui::Rect::from_min_max(
                                        rect.left_top() + Vec2::new(left * fit, top * fit),
                                        rect.left_top() + Vec2::new(x0.max(x1) * fit, y0.max(y1) * fit),
                                    ),
                                    0.0,
                                    egui::Stroke::new(1.5, Color32::from_rgb(40, 90, 180)),
                                    egui::StrokeKind::Outside,
                                );
                            }
                        }
                    }
                    ui.add_space(74.0);
                    if let Some(index) = drag_word {
                        self.selection = Some(match self.selection {
                            Some((start, _)) if !pointer_pressed && pointer_down => (start, index),
                            _ => (index, index),
                        });
                    }
                    if ui.input(|input| input.pointer.primary_released()) && self.region.is_some() {
                        self.finish_region();
                    }
                    if let Some(index) = clicked_word {
                        self.select_highlight_at(index);
                    }
                    if let Some(index) = jump {
                        self.jump_to(index);
                    }
                    let page_jump = self.scroll_to_page.is_some();
                    self.scroll_to_word = None;
                    self.scroll_to_page = None;
                    if !page_jump && !page_field_busy && visible_area > 0.0 && visible_page != self.page {
                        self.page = visible_page;
                        self.page_draft = (visible_page + 1).to_string();
                    }
                });
                self.view.record(width, output.state.clamped_offset());
            });
    }
}

impl ReaderApp {
    fn transport(&mut self, ctx: &egui::Context, anchor: egui::Pos2) {
        egui::Area::new(egui::Id::unique("transport"))
            .order(egui::Order::Foreground)
            .movable(false)
            .pivot(egui::Align2::CENTER_BOTTOM)
            .fixed_pos(anchor)
            .show(ctx, |ui| {
                egui::Frame::new()
                    .fill(Color32::from_black_alpha(205))
                    .corner_radius(30)
                    .inner_margin(7)
                    .shadow(egui::epaint::Shadow {
                        offset: [0, 5],
                        blur: 20,
                        spread: 1,
                        color: Color32::from_black_alpha(48),
                    })
                    .show(ui, |ui| {
                        ui.horizontal(|ui| {
                            ui.set_height(40.0);
                            ui.spacing_mut().item_spacing.x = 2.0;
                            let skip = |ui: &mut egui::Ui, label: &str| {
                                ui.add_sized(
                                    [44.0, 40.0],
                                    egui::Button::new(egui::RichText::new(label).color(Color32::WHITE)).frame(false),
                                )
                                .clicked()
                            };
                            if skip(ui, "−15") {
                                self.skip(-skip_seconds(15.0));
                            }
                            let (rect, response) = ui.allocate_exact_size(Vec2::splat(40.0), Sense::click());
                            let center = rect.center();
                            let painter = ui.painter();
                            painter.circle_filled(
                                center,
                                20.0,
                                Color32::from_white_alpha(if response.hovered() { 72 } else { 38 }),
                            );
                            let pause = self.playing && !self.paused;
                            if pause {
                                for x in [-4.0, 4.0] {
                                    painter.rect_filled(
                                        egui::Rect::from_center_size(center + Vec2::new(x, 0.0), Vec2::new(4.0, 15.0)),
                                        1.0,
                                        Color32::WHITE,
                                    );
                                }
                            } else {
                                painter.add(egui::Shape::convex_polygon(
                                    vec![
                                        center + Vec2::new(-5.0, -8.0),
                                        center + Vec2::new(8.0, 0.0),
                                        center + Vec2::new(-5.0, 8.0),
                                    ],
                                    Color32::WHITE,
                                    egui::Stroke::NONE,
                                ));
                            }
                            if response.on_hover_text(if pause { "Pause" } else { "Play" }).clicked() {
                                if self.paused {
                                    self.resume();
                                } else if self.playing {
                                    self.pause();
                                } else {
                                    self.generate_audio(None);
                                }
                            }
                            if skip(ui, "+15") {
                                self.skip(skip_seconds(15.0));
                            }
                        });
                    });
            });
    }

    fn skip(&mut self, delta: f64) {
        let durations: Vec<f64> = self
            .chunks
            .iter()
            .map(|chunk| chunk.as_ref().map(|item| item.duration).unwrap_or(0.0))
            .collect();
        if durations.is_empty() {
            return;
        }
        let (chunk, offset) = skip_by(self.chunk_index, self.audio.position(), delta, &durations);
        if self.chunks.get(chunk).and_then(|item| item.as_ref()).is_some() {
            let paused = self.paused;
            self.pending_start = None;
            self.play_chunk(chunk, offset);
            if paused {
                self.pause();
            }
        }
    }

    fn start_setup(&mut self) {
        let (tx, rx) = mpsc::channel();
        self.setup_rx = Some(rx);
        let engine = self.settings.engine.clone();
        self.status = format!("Preparing {}…", engine_name(&engine));
        let paths = self.paths.clone();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().expect("setup runtime");
            let result = runtime.block_on(install_voice(&paths, &engine, |progress| {
                if let Some(message) = progress.get("message").and_then(|v| v.as_str()) {
                    let _ = tx.send(SetupEvent::Progress(message.to_string()));
                }
            }));
            let _ = tx.send(SetupEvent::Finished(result));
        });
    }

    fn import_pdf(&mut self) {
        if let Some(path) = rfd::FileDialog::new().add_filter("PDF", &["pdf"]).pick_file() {
            match self.library.import_pdf_path(&path.to_string_lossy()) {
                Ok(paper) => {
                    self.refresh_library();
                    self.open_library_paper(&paper);
                }
                Err(error) => self.status = error,
            }
        }
    }

    fn import_arxiv(&mut self) {
        let raw = self.arxiv_input.clone();
        match self.runtime.block_on(self.library.import_arxiv(&raw)) {
            Ok(paper) => {
                self.refresh_library();
                self.open_library_paper(&paper);
            }
            Err(error) => self.status = error,
        }
    }

    fn open_library_paper(&mut self, paper: &Value) {
        let id = paper.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let title = paper
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled")
            .to_string();
        let has_arxiv = paper["hasArxivText"] == true && !self.library.read_tts_text(&id).trim().is_empty();
        match self.library.read_pdf(&id) {
            Ok(bytes) => self.open_bytes(bytes, id, title, has_arxiv),
            Err(error) => self.status = error,
        }
    }

    fn ask_paper(&mut self, preset: Option<String>, explanation: bool) {
        if self.chat_busy {
            return;
        }
        let question = preset.unwrap_or_else(|| self.chat_question.trim().to_string());
        if question.is_empty() {
            self.chat_note = "Enter a question about the paper.".into();
            return;
        }
        let secrets = match self.load_secrets() {
            Ok(value) => value,
            Err(error) => {
                self.chat_note = error;
                return;
            }
        };
        let paper_text = self
            .paper
            .as_ref()
            .map(|paper| {
                paper
                    .speech_words
                    .iter()
                    .map(|word| word.text.as_str())
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default();
        let history = self
            .chat_history
            .iter()
            .map(|(role, content)| json!({ "role": role, "content": content }))
            .collect::<Vec<_>>();
        if explanation {
            let explanation = json!({
                "id": crate::desktop::tools::new_id("explanation"),
                "paperId": self.paper_id,
                "source": self.region_text,
                "question": question,
                "answer": "",
                "createdAt": crate::desktop::tools::now_iso(),
            });
            self.explain_id = explanation["id"].as_str().unwrap_or("").to_string();
            if let Some(items) = self
                .annotation_state
                .get_mut("explanations")
                .and_then(|value| value.as_array_mut())
            {
                items.push(explanation);
            } else {
                self.annotation_state["explanations"] = json!([explanation]);
            }
            self.save_annotations();
        }
        self.chat_history.push(("user".into(), question.clone()));
        self.chat_question.clear();
        self.chat_note = "Reading the paper…".into();
        self.sidebar = Sidebar::Ask;
        self.chat_busy = true;
        let (tx, rx) = mpsc::channel();
        self.chat_rx = Some(rx);
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().expect("chat runtime");
            let result = runtime.block_on(ask_paper(
                &json!({ "question": question, "paperText": paper_text, "history": history }),
                &secrets,
            ));
            let _ = tx.send(result);
        });
    }

    fn poll_chat(&mut self) {
        let Some(rx) = self.chat_rx.as_ref() else { return };
        let result = match rx.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => return,
            Err(mpsc::TryRecvError::Disconnected) => Err("The chat request ended unexpectedly. Try again.".into()),
        };
        self.chat_rx = None;
        self.chat_busy = false;
        match result {
            Ok(answer) => {
                self.chat_history.push(("assistant".into(), answer.clone()));
                self.chat_answer = answer.clone();
                self.chat_note.clear();
                if !self.explain_id.is_empty() {
                    if let Some(items) = self
                        .annotation_state
                        .get_mut("explanations")
                        .and_then(|value| value.as_array_mut())
                    {
                        if let Some(item) = items.iter_mut().find(|item| {
                            item.get("id").and_then(|value| value.as_str()) == Some(self.explain_id.as_str())
                        }) {
                            item["answer"] = json!(answer);
                        }
                    }
                    self.save_annotations();
                    self.explain_id.clear();
                }
            }
            Err(error) => {
                self.chat_note = error;
                self.explain_id.clear();
            }
        }
    }

    fn draw_settings(&mut self, ui: &mut egui::Ui) {
        ui.heading("Settings");
        ui.label("API keys stay on this computer.");
        ui.label("Speech provider");
        ui.horizontal_wrapped(|ui| {
            for spec in SPEECH_PROVIDERS {
                if ui
                    .selectable_label(self.settings.provider == spec.id, spec.name)
                    .clicked()
                {
                    self.choose_speech_provider(spec.id);
                }
            }
        });
        if self.settings.provider != "local" {
            ui.label("Speech API key");
            ui.add(
                egui::TextEdit::singleline(&mut self.key_drafts[0])
                    .password(true)
                    .hint_text("Key saved on this computer"),
            );
            if find_speech(&self.settings.provider).endpoint_required {
                ui.label("Speech endpoint");
                ui.text_edit_singleline(&mut self.speech_endpoint);
            }
            if self.settings.provider == "custom" {
                ui.label("Custom voice");
                ui.text_edit_singleline(&mut self.custom_voice);
            }
        }
        ui.separator();
        ui.label("Chat provider");
        ui.horizontal_wrapped(|ui| {
            for spec in CHAT_PROVIDERS {
                if ui.selectable_label(self.chat_provider == spec.id, spec.name).clicked() {
                    self.chat_provider = spec.id.to_string();
                    self.chat_endpoint = spec.default_endpoint.to_string();
                    self.chat_model = spec.default_model.to_string();
                }
            }
        });
        if find_chat(&self.chat_provider).key_required || self.chat_provider == "custom" {
            ui.label("Chat API key");
            ui.add(
                egui::TextEdit::singleline(&mut self.key_drafts[3])
                    .password(true)
                    .hint_text("Key saved on this computer"),
            );
        }
        if find_chat(&self.chat_provider).endpoint_required {
            ui.label("Chat endpoint");
            ui.text_edit_singleline(&mut self.chat_endpoint);
        }
        if find_chat(&self.chat_provider).model_required {
            ui.label("Chat model");
            ui.text_edit_singleline(&mut self.chat_model);
        }
        if ui.button("Save settings").clicked() {
            self.save_provider_settings();
        }
        ui.label(format!(
            "Speech key saved: {}",
            self.settings_status["tts"]["providers"][&self.settings.provider]["hasKey"]
                .as_bool()
                .unwrap_or(self.settings.provider == "local")
        ));
        if !self.status.is_empty() {
            ui.label(&self.status);
        }
    }

    fn choose_speech_provider(&mut self, provider: &str) {
        if self.settings.provider == provider {
            return;
        }
        self.stop_reading();
        self.status.clear();
        self.settings.provider = provider.to_string();
        self.settings.voice = default_voice(provider, &self.settings.engine);
        let slot = &self.settings_status["tts"]["providers"][provider];
        self.speech_endpoint = slot
            .get("endpoint")
            .and_then(|value| value.as_str())
            .unwrap_or(find_speech(provider).default_endpoint)
            .to_string();
        self.key_drafts[0].clear();
    }

    fn speech_provider_ready(&self) -> bool {
        if self.settings.provider == "local" {
            return true;
        }
        let slot = &self.settings_status["tts"]["providers"][&self.settings.provider];
        if self.settings.provider == "custom" {
            return slot
                .get("endpoint")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .trim()
                .len()
                > 0
                || !self.speech_endpoint.trim().is_empty();
        }
        slot.get("hasKey").and_then(|value| value.as_bool()).unwrap_or(false)
    }

    fn apply_saved_providers(&mut self) {
        let provider = self.settings_status["tts"]["provider"]
            .as_str()
            .unwrap_or("local")
            .to_string();
        self.settings.provider = provider;
        self.chat_provider = self.settings_status["chat"]["provider"]
            .as_str()
            .unwrap_or("openai")
            .to_string();
        let chat = &self.settings_status["chat"]["providers"][&self.chat_provider];
        self.chat_endpoint = chat
            .get("endpoint")
            .and_then(|value| value.as_str())
            .unwrap_or(find_chat(&self.chat_provider).default_endpoint)
            .to_string();
        self.chat_model = chat
            .get("model")
            .and_then(|value| value.as_str())
            .unwrap_or(find_chat(&self.chat_provider).default_model)
            .to_string();
        let speech = &self.settings_status["tts"]["providers"][&self.settings.provider];
        let speech_endpoint = speech
            .get("endpoint")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        let saved_voice = speech
            .get("voice")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        self.speech_endpoint = speech_endpoint;
        self.custom_voice = self.settings_status["tts"]["customVoice"]
            .as_str()
            .unwrap_or("")
            .to_string();
        if self.settings.provider == "custom" {
            self.settings.voice = if self.custom_voice.trim().is_empty() {
                "custom".into()
            } else {
                self.custom_voice.clone()
            };
        } else if self.settings.provider != "local" {
            self.settings.voice = if saved_voice.is_empty() {
                default_voice(&self.settings.provider, &self.settings.engine)
            } else {
                saved_voice
            };
        }
    }

    fn save_provider_settings(&mut self) {
        let speech_provider = self.settings.provider.clone();
        let mut speech_slot = json!({
            "endpoint": self.speech_endpoint,
            "voice": if speech_provider == "custom" { self.custom_voice.clone() } else { self.settings.voice.clone() },
        });
        if !self.key_drafts[0].trim().is_empty() {
            speech_slot["key"] = json!(self.key_drafts[0].trim());
        }
        let mut chat_slot = json!({
            "endpoint": self.chat_endpoint,
            "model": self.chat_model,
        });
        if !self.key_drafts[3].trim().is_empty() {
            chat_slot["key"] = json!(self.key_drafts[3].trim());
        }
        let payload = json!({
            "tts": {
                "provider": speech_provider,
                "customVoice": self.custom_voice,
                "providers": { speech_provider.clone(): speech_slot },
            },
            "chat": {
                "provider": self.chat_provider,
                "providers": { self.chat_provider.clone(): chat_slot },
            }
        });
        let keys = &self.keys;
        match self.runtime.block_on(self.secrets.save(
            &payload,
            |plain| {
                let keys = keys;
                async move { keys.encrypt(&plain) }
            },
            |encoded| {
                let keys = keys;
                async move { keys.decrypt(&encoded) }
            },
        )) {
            Ok(status) => {
                self.settings_status = status;
                self.key_drafts = Default::default();
                self.apply_saved_providers();
                self.status = "Settings saved.".into();
            }
            Err(error) => self.status = error,
        }
    }

    fn go_page(&mut self, page: usize) {
        let last = self
            .paper
            .as_ref()
            .map(|paper| paper.pages.len().saturating_sub(1))
            .unwrap_or(0);
        self.page = page.min(last);
        self.page_draft = (self.page + 1).to_string();
        self.scroll_to_page = Some(self.page);
        self.follow_audio = false;
    }

    fn select_highlight_at(&mut self, word_index: usize) {
        let Some(paper) = self.paper.as_ref() else { return };
        let offsets = word_offsets(&paper.words);
        let Some((start, end)) = offsets.get(word_index).copied() else {
            return;
        };
        let found = paper_highlights(&self.annotation_state, &self.paper_id)
            .into_iter()
            .find(|item| {
                let from = item.get("start").and_then(|value| value.as_u64()).unwrap_or(0) as usize;
                let to = item.get("end").and_then(|value| value.as_u64()).unwrap_or(0) as usize;
                start < to && from < end
            })
            .and_then(|item| item.get("id").and_then(|value| value.as_str()).map(|id| id.to_string()));
        if let Some(id) = found {
            if self.active_highlight != id {
                self.comment_draft.clear();
            }
            self.active_highlight = id;
            self.sidebar = Sidebar::Listen;
            self.reveal_notes = true;
        }
    }

    fn save_highlight_comment(&mut self) {
        let body = self.comment_draft.trim().to_string();
        if body.is_empty() || self.active_highlight.is_empty() {
            return;
        }
        let comment = json!({
            "id": crate::desktop::tools::new_id("comment"),
            "highlightId": self.active_highlight,
            "paperId": self.paper_id,
            "body": body,
            "createdAt": crate::desktop::tools::now_iso(),
        });
        if let Some(items) = self
            .annotation_state
            .get_mut("comments")
            .and_then(|value| value.as_array_mut())
        {
            items.push(comment);
        } else {
            self.annotation_state["comments"] = json!([comment]);
        }
        self.save_annotations();
        self.comment_draft.clear();
    }

    fn finish_region(&mut self) {
        let Some(paper) = self.paper.as_ref() else { return };
        let words = &paper.words;
        let Some((page, x0, y0, x1, y1)) = self.region else {
            return;
        };
        if (x1 - x0).abs() < 12.0 || (y1 - y0).abs() < 12.0 {
            self.region = None;
            self.region_text.clear();
            return;
        }
        let left = x0.min(x1);
        let right = x0.max(x1);
        let top = y0.min(y1);
        let bottom = y0.max(y1);
        let text = words
            .iter()
            .filter(|word| {
                word.page == page
                    && word.x < right
                    && word.x + word.w > left
                    && word.y < bottom
                    && word.y + word.h > top
            })
            .map(|word| word.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        self.region_text = text;
    }

    fn explain_region(&mut self) {
        let text = self.region_text.clone();
        let prompt = if text.is_empty() {
            "Explain the selected figure, table, or formula from this paper.".to_string()
        } else {
            format!("Explain this figure, table, or formula:\n\n{text}")
        };
        self.ask_paper(Some(prompt), true);
    }
}

fn install_typography(ctx: &egui::Context) {
    // Use a system serif if available, keeping the distribution self-contained.
    let mut fonts = egui::FontDefinitions::default();
    let mut family = fonts.families[&egui::FontFamily::Proportional].clone();
    let paths = [
        "/System/Library/Fonts/Supplemental/Georgia.ttf",
        "C:/Windows/Fonts/georgia.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    ];
    if let Some(data) = paths.iter().find_map(|p| std::fs::read(p).ok()) {
        fonts
            .font_data
            .insert("serif".into(), egui::FontData::from_owned(data).into());
        family.insert(0, "serif".into());
    }
    fonts
        .families
        .insert(egui::FontFamily::Name("Reader serif".into()), family);
    ctx.set_fonts(fonts);
}

const ACCENT: Color32 = Color32::from_rgb(33, 99, 87);

fn engine_name(engine: &str) -> &str {
    match engine {
        "kokoro" => "Kokoro",
        "phonon" => "Phonon",
        "pocket" => "Pocket TTS",
        _ => engine,
    }
}

fn default_voice(provider: &str, engine: &str) -> String {
    speech_voices(provider, engine)
        .first()
        .map(|(id, _)| (*id).to_string())
        .unwrap_or_else(|| "af_heart".into())
}

fn voice_label(provider: &str, engine: &str, voice: &str) -> String {
    speech_voices(provider, engine)
        .into_iter()
        .find(|(id, _)| *id == voice)
        .map(|(_, label)| label.to_string())
        .unwrap_or_else(|| voice.to_string())
}

fn speech_voices(provider: &str, engine: &str) -> Vec<(&'static str, &'static str)> {
    match provider {
        "elevenlabs" => vec![
            ("JBFqnCBsd6RMkjVDRZzb", "George"),
            ("EXAVITQu4vr4xnSDxMaL", "Sarah"),
            ("onwK4e9ZLuTAKqWW03F9", "Daniel"),
        ],
        "gradium" => vec![
            ("Bla6SbVMczYnOhfK", "Marlowe"),
            ("2rvLkgYrTjtRKncj", "Warren"),
            ("jtEKaLYNn6iif5PR", "Sydney"),
            ("KWJiFWu2O9nMPYcR", "John"),
            ("So1JQqkLvBzUhTIP", "Lydia"),
            ("A255XGZGUmCRQF3X", "Jasper"),
        ],
        "openai" => vec![
            ("alloy", "alloy"),
            ("ash", "ash"),
            ("coral", "coral"),
            ("echo", "echo"),
            ("fable", "fable"),
            ("onyx", "onyx"),
            ("nova", "nova"),
            ("sage", "sage"),
            ("shimmer", "shimmer"),
        ],
        "custom" => vec![("custom", "Custom")],
        _ if engine == "pocket" => vec![
            ("alba", "alba"),
            ("anna", "anna"),
            ("george", "george"),
            ("jane", "jane"),
            ("jean", "jean"),
            ("mary", "mary"),
            ("michael", "michael"),
            ("paul", "paul"),
            ("vera", "vera"),
        ],
        _ if engine == "phonon" => vec![("default", "default")],
        _ => KOKORO_FALLBACK_VOICES.iter().map(|voice| (*voice, *voice)).collect(),
    }
}

fn highlight_comments(state: &Value, highlight_id: &str) -> Vec<String> {
    state
        .get("comments")
        .and_then(|value| value.as_array())
        .map(|comments| {
            comments
                .iter()
                .filter(|comment| comment.get("highlightId").and_then(|value| value.as_str()) == Some(highlight_id))
                .map(|comment| {
                    comment
                        .get("body")
                        .and_then(|value| value.as_str())
                        .unwrap_or("")
                        .to_string()
                })
                .collect()
        })
        .unwrap_or_default()
}

fn engine_label(engine: &str, source: &str, timing: &str) -> String {
    let name = match engine {
        "kokoro" => "Kokoro",
        "phonon" => "Phonon",
        "pocket" => "Pocket TTS",
        other => other,
    };
    let mut label = name.to_string();
    if source == "arxiv" {
        label.push_str(" · arXiv text");
    }
    if timing == "estimated" {
        label.push_str(" · estimated timing");
    }
    label
}
