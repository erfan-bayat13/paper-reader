use crate::chat::ask_paper;
use crate::desktop::audio::AudioOut;
use crate::desktop::keys::KeyBox;
use crate::desktop::paths::{runtime_paths, sample_pdf};
use crate::annotations::AnnotationStore;
use crate::desktop::pdf::{open_pdf, word_at, OpenPdf};
use crate::desktop::tools::{
    extract_citation_details, find_matches, highlight_color, highlight_value, joined_word_text, normalize_query,
    note_value, page_texts, paper_highlights, paper_notes, selection_range, word_offsets, words_overlapping,
    CitationDetails, SearchMatch,
};
use crate::export::write_export;
use crate::desktop::speech::{
    persist_position, restored_target, skip_by, SpeechCommand, SpeechEvent, SpeechSettings, SpeechWorker,
    PreparedChunk,
};
use crate::library::Library;
use crate::paths::RuntimePaths;
use crate::secrets::SecretStore;
use crate::providers::{find_chat, find_speech, CHAT_PROVIDERS, SPEECH_PROVIDERS};
use crate::speech_plan::{highlight_role, index_for_time, readable_word_count, skip_seconds};
use crate::speech_skip::{body_word_count, front_matter_range, SpeechWord};
use crate::tts_setup::{inspect_local_speech, setup_speech};
use crate::voices::KOKORO_FALLBACK_VOICES;
use eframe::egui::{self, Color32, ColorImage, Sense, TextureHandle, TextureOptions, Vec2};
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

struct ReaderApp {
    paths: RuntimePaths,
    library: Library,
    secrets: SecretStore,
    keys: KeyBox,
    runtime: tokio::runtime::Runtime,
    speech: SpeechWorker,
    audio: AudioOut,
    paper: Option<OpenPdf>,
    textures: Vec<TextureHandle>,
    paper_id: String,
    paper_title: String,
    has_arxiv: bool,
    status: String,
    generating: bool,
    playing: bool,
    paused: bool,
    chunks: Vec<Option<PreparedChunk>>,
    ranges_len: usize,
    chunk_index: usize,
    active_word: i32,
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
    page: usize,
    page_draft: String,
    scroll_to_page: Option<usize>,
    comment_draft: String,
    active_highlight: String,
    region: Option<(usize, f32, f32, f32, f32)>,
    region_text: String,
    explain_id: String,
    speech_status: Value,
    setup_rx: Option<Receiver<String>>,
    scale: f32,
    annotations: AnnotationStore,
    annotation_state: Value,
    show_notes: bool,
    show_details: bool,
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
        cc.egui_ctx.set_visuals(egui::Visuals::light());
        let keys = KeyBox::open(&paths.user_data).unwrap_or_else(|_| KeyBox::open(&paths.user_data).expect("key box"));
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
            textures: Vec::new(),
            paper_id: "sample".into(),
            paper_title: "Sample paper".into(),
            has_arxiv: false,
            status: String::new(),
            generating: false,
            playing: false,
            paused: false,
            chunks: Vec::new(),
            ranges_len: 0,
            chunk_index: 0,
            active_word: -1,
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
            show_notes: false,
            show_details: false,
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
            app.open_bytes(bytes, "sample".into(), "Sparse Retrieval for Scientific Papers".into(), false);
        } else {
            app.status = "The sample paper is missing.".into();
        }
        app
    }

    fn open_bytes(&mut self, bytes: Vec<u8>, paper_id: String, title: String, has_arxiv: bool) {
        self.stop_reading(false);
        match open_pdf(bytes, self.scale) {
            Ok(paper) => {
                self.paper = Some(paper);
                self.textures.clear();
                self.paper_id = paper_id;
                self.paper_title = title;
                self.has_arxiv = has_arxiv;
                if !has_arxiv {
                    self.settings.source = "pdf".into();
                }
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
        let pages = page_texts(&paper.words, paper.pages.len());
        self.citation = Some(extract_citation_details(&pages));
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
        if let Some(found) = self.search_matches.get(self.search_index.min(self.search_matches.len().saturating_sub(1))) {
            self.search_words = words_overlapping(&offsets, found.start, found.end);
            self.scroll_to_word = self.search_words.first().copied();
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
        let Some((text, from, to)) = selection_range(&paper.words, start, end) else { return };
        let highlight = highlight_value(&self.paper_id, &text, from, to, &self.highlight_color_name);
        if let Some(items) = self.annotation_state.get_mut("highlights").and_then(|value| value.as_array_mut()) {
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

    fn load_secrets(&self) -> Value {
        let keys = &self.keys;
        self.runtime
            .block_on(self.secrets.load(
                |plain| {
                    let keys = keys;
                    async move { keys.encrypt(&plain) }
                },
                |encoded| {
                    let keys = keys;
                    async move { keys.decrypt(&encoded) }
                },
            ))
            .unwrap_or(json!({ "tts": { "provider": "local", "providers": {} } }))
    }

    fn refresh_settings_status(&mut self) {
        let keys = &self.keys;
        self.settings_status = self
            .runtime
            .block_on(self.secrets.public_status(
                |plain| {
                    let keys = keys;
                    async move { keys.encrypt(&plain) }
                },
                |encoded| {
                    let keys = keys;
                    async move { keys.decrypt(&encoded) }
                },
            ))
            .unwrap_or(json!({}));
    }

    fn kokoro_ready(&self) -> bool {
        self.speech_status
            .get("setupReady")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    }

    fn generate_audio(&mut self) {
        if self.generating {
            return;
        }
        if self.settings.provider == "local" && self.settings.engine == "kokoro" && !self.kokoro_ready() {
            self.status = "Install Kokoro before generating audio.".into();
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
        let words = paper.speech_words.clone();
        let arxiv_text = if self.settings.source == "arxiv" && self.has_arxiv {
            self.library.read_tts_text(&self.paper_id)
        } else {
            String::new()
        };
        let arxiv_headings = if self.settings.source == "arxiv" && self.has_arxiv {
            self.runtime
                .block_on(self.library.read_tts_headings(&self.paper_id))
        } else {
            Vec::new()
        };
        self.audio.stop();
        self.playing = false;
        self.paused = false;
        self.active_word = -1;
        self.chunks.clear();
        self.ranges_len = 0;
        self.chunk_index = 0;
        self.generating = true;
        self.status = "Generating audio".into();
        let _ = self.speech.tx.send(SpeechCommand::Prepare {
            paper_id: self.paper_id.clone(),
            words,
            settings: self.settings.clone(),
            secrets: self.load_secrets(),
            arxiv_text,
            arxiv_headings,
            from_index: 0,
            skip_authors: true,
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
                self.play_chunk(chunk, offset);
                return;
            }
        }
        let words = paper.speech_words.clone();
        self.stop_reading(false);
        self.generating = true;
        self.status = "Generating audio".into();
        let _ = self.speech.tx.send(SpeechCommand::Prepare {
            paper_id: self.paper_id.clone(),
            words,
            settings: self.settings.clone(),
            secrets: self.load_secrets(),
            arxiv_text: if self.settings.source == "arxiv" { self.library.read_tts_text(&self.paper_id) } else { String::new() },
            arxiv_headings: Vec::new(),
            from_index: word_index,
            skip_authors: false,
        });
    }

    fn play_chunk(&mut self, index: usize, offset: f64) {
        let Some(chunk) = self.chunks.get(index).and_then(|item| item.clone()) else {
            return;
        };
        if let Err(error) = self.audio.play(chunk.wav.clone(), offset, self.settings.speed, chunk.duration) {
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

    fn stop_reading(&mut self, finished: bool) {
        let _ = self.speech.tx.send(SpeechCommand::Cancel);
        self.audio.stop();
        self.playing = false;
        self.paused = false;
        self.generating = false;
        if finished {
            self.save_place(true);
        }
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
        while let Ok(event) = self.speech.rx.try_recv() {
            match event {
                SpeechEvent::Status(text) => {
                    if !self.paused {
                        self.status = text;
                    }
                }
                SpeechEvent::Generating(flag) => self.generating = flag,
                SpeechEvent::Ranges { ranges, source, text_key: _ } => {
                    self.ranges_len = ranges.len();
                    self.chunks = vec![None; ranges.len()];
                    self.settings.source = source;
                }
                SpeechEvent::Restored { chunks, ranges } => {
                    self.ranges_len = ranges.len();
                    self.chunks = chunks;
                    if !self.playing {
                        self.start_from_saved();
                    }
                }
                SpeechEvent::Chunk { index, chunk } => {
                    if index >= self.chunks.len() {
                        self.chunks.resize(index + 1, None);
                    }
                    self.chunks[index] = Some(chunk);
                    if !self.playing && !self.paused && index == 0 {
                        self.start_from_saved();
                    } else if self.playing && !self.paused && self.audio.ended() {
                        self.advance_chunk();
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
        if let Some(rx) = self.setup_rx.as_ref() {
            if let Ok(message) = rx.try_recv() {
                self.status = message;
                if self.status == "Local speech is ready" || self.status.starts_with("Could not") {
                    self.setup_rx = None;
                    self.refresh_speech_status();
                }
            }
        }
    }

    fn start_from_saved(&mut self) {
        let Some(paper) = self.paper.as_ref() else { return };
        let readable = readable_word_count(0, body_word_count(&paper.speech_words), paper.speech_words.len());
        let ranges: Vec<_> = self
            .chunks
            .iter()
            .filter_map(|chunk| chunk.as_ref().map(|item| item.range.clone()))
            .collect();
        let (chunk_index, offset, word_index) = if ranges.len() == self.chunks.len() && !ranges.is_empty() {
            restored_target(&self.paths, &self.paper_id, &ranges, readable, &self.settings, &self.settings.source)
        } else {
            (0, 0.0, 0)
        };
        if self.chunks.get(chunk_index).and_then(|item| item.as_ref()).is_some() {
            self.active_word = word_index as i32;
            self.play_chunk(chunk_index, offset);
        } else if self.chunks.first().and_then(|item| item.as_ref()).is_some() {
            self.play_chunk(0, 0.0);
        }
    }

    fn advance_chunk(&mut self) {
        let next = self.chunk_index + 1;
        if next >= self.chunks.len() {
            self.playing = false;
            self.paused = false;
            self.audio.stop();
            self.save_place(true);
            self.status = "Audio ready".into();
            return;
        }
        if self.chunks[next].is_some() {
            self.play_chunk(next, 0.0);
        } else {
            self.status = "Generating audio".into();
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

    fn ensure_textures(&mut self, ctx: &egui::Context) {
        let Some(paper) = self.paper.as_ref() else { return };
        if self.textures.len() == paper.pages.len() {
            return;
        }
        self.textures = paper
            .pages
            .iter()
            .enumerate()
            .map(|(index, page)| {
                let image = ColorImage::from_rgba_unmultiplied([page.width as usize, page.height as usize], &page.rgba);
                ctx.load_texture(format!("pdf-page-{index}"), image, TextureOptions::NEAREST)
            })
            .collect();
    }
}

impl eframe::App for ReaderApp {
    fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.poll_speech();
        self.poll_chat();
        self.tick_playback();
        if self.playing || self.generating || self.chat_busy {
            ctx.request_repaint_after(Duration::from_millis(40));
        }
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        self.ensure_textures(ui.ctx());
        egui::Panel::top("titlebar").show(ui, |ui| {
            ui.horizontal(|ui| {
                if ui.button("Library").clicked() {
                    self.show_library = !self.show_library;
                    self.show_settings = false;
                }
                if ui.button("Settings").clicked() {
                    self.show_settings = !self.show_settings;
                    self.show_library = false;
                    self.show_notes = false;
                    self.show_details = false;
                    self.refresh_settings_status();
                }
                if ui.button("Notes").clicked() {
                    self.show_notes = !self.show_notes;
                    self.show_details = false;
                    self.show_settings = false;
                }
                if ui.button("Details").clicked() {
                    self.show_details = !self.show_details;
                    self.show_notes = false;
                    self.show_settings = false;
                    self.refresh_citation();
                }
                ui.heading("Paper Reader");
                ui.label(&self.paper_title);
            });
        });

        egui::Panel::right("speech")
            .resizable(false)
            .exact_size(320.0)
            .show(ui, |ui| {
                ui.heading("Read aloud");
                ui.label("Speech");
                ui.horizontal_wrapped(|ui| {
                    for spec in SPEECH_PROVIDERS {
                        if ui.selectable_label(self.settings.provider == spec.id, spec.name).clicked() {
                            self.choose_speech_provider(spec.id);
                        }
                    }
                });
                if self.settings.provider == "local" {
                    ui.label("Engine");
                    egui::ComboBox::from_id_salt("engine")
                        .selected_text(&self.settings.engine)
                        .show_ui(ui, |ui| {
                            for engine in ["kokoro", "phonon", "pocket"] {
                                ui.selectable_value(&mut self.settings.engine, engine.to_string(), engine);
                            }
                        });
                } else if self.speech_provider_ready() {
                    ui.label("Keys and endpoints are in Settings.");
                } else {
                    ui.label("Add this speech key in Settings.");
                }
                ui.label("Voice");
                let voices = speech_voices(&self.settings.provider, &self.settings.engine);
                egui::ComboBox::from_id_salt("voice")
                    .selected_text(voice_label(&self.settings.provider, &self.settings.voice))
                    .show_ui(ui, |ui| {
                        for (id, label) in voices {
                            ui.selectable_value(&mut self.settings.voice, id.to_string(), label);
                        }
                    });
                ui.add(egui::Slider::new(&mut self.settings.pace, 0.5..=2.0).text("Pace"));
                if ui
                    .add(egui::Slider::new(&mut self.settings.speed, 0.5..=2.0).text("Playback speed"))
                    .changed()
                {
                    self.audio.set_speed(self.settings.speed);
                }
                if self.has_arxiv {
                    ui.horizontal(|ui| {
                        ui.selectable_value(&mut self.settings.source, "pdf".into(), "PDF text");
                        ui.selectable_value(&mut self.settings.source, "arxiv".into(), "arXiv text");
                    });
                    ui.label("arXiv HTML is used only for read-aloud.");
                }
                if self.settings.provider == "local" && self.settings.engine == "kokoro" && !self.kokoro_ready() {
                    if ui.button("Install").clicked() {
                        self.start_setup();
                    }
                }
                if ui.button("Generate audio").clicked() {
                    self.generate_audio();
                }
                if self.paused {
                    ui.label("Paused");
                } else if self.generating {
                    ui.horizontal(|ui| {
                        ui.spinner();
                        ui.label("Generating audio");
                    });
                } else if !self.status.is_empty() {
                    ui.label(&self.status);
                }
                ui.separator();
                self.draw_chat(ui);
            });

        egui::Panel::bottom("transport").show(ui, |ui| {
            ui.horizontal(|ui| {
                if ui.button("−15s").clicked() {
                    self.skip(-skip_seconds(15.0));
                }
                let label = if self.paused || !self.playing { "Play" } else { "Pause" };
                if ui.button(label).clicked() {
                    if self.paused {
                        self.resume();
                    } else if self.playing {
                        self.pause();
                    } else if self.chunks.iter().any(|chunk| chunk.is_some()) {
                        self.start_from_saved();
                    } else {
                        self.generate_audio();
                    }
                }
                if ui.button("+15s").clicked() {
                    self.skip(skip_seconds(15.0));
                }
            });
        });

        if self.show_library {
            egui::Panel::left("library").exact_size(240.0).show(ui, |ui| {
                ui.heading("Library");
                if ui.button("Import PDF").clicked() {
                    self.import_pdf();
                }
                ui.horizontal(|ui| {
                    ui.text_edit_singleline(&mut self.arxiv_input);
                    if ui.button("Open arXiv").clicked() {
                        self.import_arxiv();
                    }
                });
                if self.library_papers.is_empty() {
                    ui.label("No papers yet");
                }
                let papers = self.library_papers.clone();
                for paper in papers {
                    let title = paper.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
                    if ui.button(title).clicked() {
                        self.open_library_paper(&paper);
                    }
                }
            });
        }

        egui::CentralPanel::default().show(ui, |ui| {
            if self.show_settings {
                self.draw_settings(ui);
                return;
            }
            if self.show_notes {
                self.draw_notes(ui);
            }
            if self.show_details {
                self.draw_details(ui);
            }
            ui.horizontal(|ui| {
                let search = ui.add(
                    egui::TextEdit::singleline(&mut self.search_query)
                        .desired_width(220.0)
                        .hint_text("Search the paper"),
                );
                if search.changed() || ui.button("Search").clicked() {
                    self.search_index = 0;
                    self.run_search();
                }
                if ui.button("Previous").clicked() {
                    self.step_search(-1);
                }
                if ui.button("Next").clicked() {
                    self.step_search(1);
                }
                if self.search_matches.is_empty() {
                    ui.label(if self.search_query.trim().is_empty() { "" } else { "No matches" });
                } else {
                    ui.label(format!("{} / {}", self.search_index + 1, self.search_matches.len()));
                }
                for (name, label) in [("yellow", "Yellow"), ("green", "Green"), ("blue", "Blue"), ("pink", "Pink")] {
                    ui.selectable_value(&mut self.highlight_color_name, name.to_string(), label);
                }
                if ui.button("Highlight").clicked() {
                    self.save_selection_highlight();
                }
            });
            let mut page_field_busy = false;
            ui.horizontal(|ui| {
                if ui.button("−").clicked() {
                    self.zoom = (self.zoom - 0.1).max(0.5);
                    self.scroll_to_page = Some(self.page);
                }
                ui.label(format!("{}%", (self.zoom * 100.0).round() as i32));
                if ui.button("+").clicked() {
                    self.zoom = (self.zoom + 0.1).min(3.0);
                    self.scroll_to_page = Some(self.page);
                }
                if ui.button("Width").clicked() {
                    self.zoom = 1.0;
                    self.scroll_to_page = Some(self.page);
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
                            matches!(event, egui::Event::Key { key: egui::Key::Enter, pressed: true, .. })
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
            });
            ui.label("Drag across words to select them, then Highlight. Ctrl-drag a figure, table, or formula, then Explain. Double-click a word to jump read-aloud.");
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
            egui::ScrollArea::both().show(ui, |ui| {
                let Some(paper) = self.paper.as_ref() else {
                    ui.label("Open a paper to read.");
                    return;
                };
                let words = paper.words.clone();
                let speech_words = paper.speech_words.clone();
                let offsets = word_offsets(&words);
                let clip = ui.clip_rect();
                let mut visible_page = self.page;
                let mut visible_area = 0.0_f32;
                let saved = paper_highlights(&self.annotation_state, &self.paper_id)
                    .into_iter()
                    .filter_map(|item| {
                        let start = item.get("start").and_then(|value| value.as_u64())? as usize;
                        let end = item.get("end").and_then(|value| value.as_u64())? as usize;
                        let color = item.get("color").and_then(|value| value.as_str()).unwrap_or("yellow").to_string();
                        let id = item.get("id").and_then(|value| value.as_str()).unwrap_or("").to_string();
                        Some((words_overlapping(&offsets, start, end), color, id))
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
                for page_index in 0..self.textures.len() {
                    let native = self.textures[page_index].resolution_vec2();
                    let fit = (ui.available_width() / native.x).min(1.0) * self.zoom;
                    let size = native * fit;
                    let response = ui.add(
                        egui::Image::from_texture(&self.textures[page_index])
                            .sense(Sense::click_and_drag())
                            .fit_to_exact_size(size),
                    );
                    let rect = response.rect;
                    let shown = rect.intersect(clip);
                    if shown.is_positive() {
                        let area = shown.width() * shown.height();
                        if area > visible_area {
                            visible_area = area;
                            visible_page = page_index;
                        }
                    }
                    let point = |pointer: egui::Pos2| {
                        ((pointer.x - rect.left()) / fit, (pointer.y - rect.top()) / fit)
                    };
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
                        if response.double_clicked() {
                            if let Some(index) = word_at(&words, page_index, x, y) {
                                jump = Some(index);
                            }
                        } else if response.dragged() || response.drag_started() {
                            if let Some(index) = word_at(&words, page_index, x, y) {
                                drag_word = Some(index);
                            }
                        } else if response.clicked() {
                            clicked_word = word_at(&words, page_index, x, y);
                        }
                    }
                    let painter = ui.painter_at(rect);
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
                    for (index, word) in words.iter().enumerate() {
                        if word.page != page_index {
                            continue;
                        }
                        if skipped_front_matter(&speech_words, index) {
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
                            ui.scroll_to_rect(
                                egui::Rect::from_min_max(rect.left_top(), word_rect.right_bottom()),
                                Some(egui::Align::Center),
                            );
                        }
                    }
                    ui.add_space(16.0);
                }
                if let Some(index) = drag_word {
                    self.selection = Some(match self.selection {
                        Some((start, _)) if ui.input(|input| input.pointer.primary_down()) => (start, index),
                        _ => (index, index),
                    });
                }
                if let Some(index) = clicked_word {
                    self.select_highlight_at(index);
                }
                if !ui.input(|input| input.pointer.primary_down()) && self.region.is_some() {
                    self.finish_region(&words);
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
        });
    }
}

impl ReaderApp {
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
            self.play_chunk(chunk, offset);
        }
    }

    fn start_setup(&mut self) {
        let (tx, rx) = mpsc::channel();
        self.setup_rx = Some(rx);
        let paths = self.paths.clone();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().expect("setup runtime");
            let result = runtime.block_on(setup_speech(&paths, |progress| {
                if let Some(message) = progress.get("message").and_then(|v| v.as_str()) {
                    let _ = tx.send(message.to_string());
                }
            }));
            match result {
                Ok(_) => {
                    let _ = tx.send("Local speech is ready".into());
                }
                Err(error) => {
                    let _ = tx.send(format!("Could not set up speech: {error}"));
                }
            }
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
        let title = paper.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled").to_string();
        let has_arxiv = paper.get("hasArxivText").and_then(|v| v.as_bool()).unwrap_or(false)
            || paper.get("arxivId").and_then(|v| v.as_str()).map(|id| !id.is_empty()).unwrap_or(false);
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
            if let Some(items) = self.annotation_state.get_mut("explanations").and_then(|value| value.as_array_mut()) {
                items.push(explanation);
            } else {
                self.annotation_state["explanations"] = json!([explanation]);
            }
            self.save_annotations();
        }
        self.chat_history.push(("user".into(), question.clone()));
        self.chat_question.clear();
        self.chat_note = "Reading the paper…".into();
        self.chat_busy = true;
        let secrets = self.load_secrets();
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
        let Ok(result) = rx.try_recv() else { return };
        self.chat_rx = None;
        self.chat_busy = false;
        match result {
            Ok(answer) => {
                self.chat_history.push(("assistant".into(), answer.clone()));
                self.chat_answer = answer.clone();
                self.chat_note.clear();
                if !self.explain_id.is_empty() {
                    if let Some(items) = self.annotation_state.get_mut("explanations").and_then(|value| value.as_array_mut()) {
                        if let Some(item) = items.iter_mut().find(|item| item.get("id").and_then(|value| value.as_str()) == Some(self.explain_id.as_str())) {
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

    fn draw_notes(&mut self, ui: &mut egui::Ui) {
        ui.heading("Notes");
        ui.label("Notes and highlights stay on this computer.");
        ui.add(
            egui::TextEdit::multiline(&mut self.note_draft)
                .desired_rows(2)
                .hint_text("Write a note"),
        );
        ui.horizontal(|ui| {
            if ui.button("Save note").clicked() {
                let body = self.note_draft.trim().to_string();
                if !body.is_empty() {
                    let note = note_value(&self.paper_id, &body);
                    if let Some(items) = self.annotation_state.get_mut("notes").and_then(|value| value.as_array_mut()) {
                        items.push(note);
                    } else {
                        self.annotation_state["notes"] = json!([note]);
                    }
                    self.save_annotations();
                    self.note_draft.clear();
                }
            }
            if ui.button("Export").clicked() {
                match write_export(&self.annotation_state, &self.paths.user_data.join("exports")) {
                    Ok(result) => {
                        let notes = result.get("notes").and_then(|value| value.as_u64()).unwrap_or(0);
                        let highlights = result.get("highlights").and_then(|value| value.as_u64()).unwrap_or(0);
                        self.export_status = format!("Exported {notes} notes and {highlights} highlights.");
                    }
                    Err(error) => self.export_status = error,
                }
            }
        });
        if !self.export_status.is_empty() {
            ui.label(&self.export_status);
        }
        let notes = paper_notes(&self.annotation_state, &self.paper_id)
            .into_iter()
            .map(|note| note.get("body").and_then(|value| value.as_str()).unwrap_or("").to_string())
            .collect::<Vec<_>>();
        if notes.is_empty() {
            ui.label("No notes yet");
        }
        for body in notes {
            ui.label(body);
        }
        let highlights = paper_highlights(&self.annotation_state, &self.paper_id);
        if !highlights.is_empty() {
            ui.separator();
            ui.label("Highlights");
            for item in highlights {
                let id = item.get("id").and_then(|value| value.as_str()).unwrap_or("").to_string();
                let text = item.get("text").and_then(|value| value.as_str()).unwrap_or("");
                let selected = self.active_highlight == id;
                if ui.selectable_label(selected, text).clicked() {
                    self.active_highlight = id;
                }
            }
        }
        if !self.active_highlight.is_empty() {
            ui.separator();
            ui.label("Comment");
            ui.add(egui::TextEdit::multiline(&mut self.comment_draft).desired_rows(2).hint_text("Comment on this highlight"));
            if ui.button("Save comment").clicked() {
                self.save_highlight_comment();
            }
            for body in highlight_comments(&self.annotation_state, &self.active_highlight) {
                ui.label(body);
            }
        }
        ui.separator();
    }

    fn draw_chat(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.label("Ask the paper");
            ui.label(find_chat(&self.chat_provider).name);
        });
        egui::ScrollArea::vertical().max_height(180.0).stick_to_bottom(true).show(ui, |ui| {
            if self.chat_history.is_empty() {
                ui.label("Ask a question about this paper.");
            }
            for (role, content) in &self.chat_history {
                let prefix = if role == "assistant" { "Paper" } else { "You" };
                ui.label(format!("{prefix}: {content}"));
            }
        });
        ui.horizontal_wrapped(|ui| {
            if ui.button("Core idea").clicked() {
                self.ask_paper(Some("What is the core idea of this paper?".into()), false);
            }
            if ui.button("Prior work").clicked() {
                self.ask_paper(Some("How does this paper differ from prior work?".into()), false);
            }
            if ui.button("Limitations").clicked() {
                self.ask_paper(Some("What are the limitations of this paper?".into()), false);
            }
        });
        let response = ui.add(egui::TextEdit::singleline(&mut self.chat_question).hint_text("Ask about this paper"));
        let enter = ui.input(|input| input.key_pressed(egui::Key::Enter)) && (response.has_focus() || response.lost_focus());
        if ui.button("Ask").clicked() || enter {
            self.ask_paper(None, false);
        }
        if self.chat_busy {
            ui.horizontal(|ui| {
                ui.spinner();
                ui.label("Reading the paper…");
            });
        } else if !self.chat_note.is_empty() {
            ui.label(&self.chat_note);
        }
    }

    fn draw_details(&mut self, ui: &mut egui::Ui) {
        ui.heading("Citation");
        let Some(details) = self.citation.as_ref() else {
            ui.label("Citation details unavailable");
            ui.separator();
            return;
        };
        if !details.title.is_empty() {
            ui.label(&details.title);
        }
        if !details.authors.is_empty() {
            let authors = details
                .authors
                .iter()
                .map(|author| author.name.as_str())
                .collect::<Vec<_>>()
                .join("; ");
            ui.label(format!("Authors: {authors}"));
        }
        if !details.year.is_empty() {
            ui.label(format!("Year: {}", details.year));
        }
        if !details.venue.is_empty() {
            ui.label(format!("Venue: {}", details.venue));
        }
        if let Some(arxiv) = details.arxiv.as_ref() {
            ui.label(format!("arXiv: {}", arxiv.id));
        }
        if !details.formatted.is_empty() {
            ui.label(&details.formatted);
        }
        if details.references.is_empty() {
            ui.label("No references found");
        } else {
            ui.label("References");
            for reference in &details.references {
                ui.label(format!("{}. {}", reference.number, reference.text));
            }
        }
        ui.separator();
    }

    fn draw_settings(&mut self, ui: &mut egui::Ui) {
        ui.heading("Settings");
        ui.label("API keys stay on this computer.");
        ui.label("Speech provider");
        ui.horizontal_wrapped(|ui| {
            for spec in SPEECH_PROVIDERS {
                if ui.selectable_label(self.settings.provider == spec.id, spec.name).clicked() {
                    self.choose_speech_provider(spec.id);
                }
            }
        });
        if self.settings.provider != "local" {
            ui.label("Speech API key");
            ui.add(egui::TextEdit::singleline(&mut self.key_drafts[0]).password(true).hint_text("Key saved on this computer"));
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
            ui.add(egui::TextEdit::singleline(&mut self.key_drafts[3]).password(true).hint_text("Key saved on this computer"));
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
            return slot.get("endpoint").and_then(|value| value.as_str()).unwrap_or("").trim().len() > 0
                || !self.speech_endpoint.trim().is_empty();
        }
        slot.get("hasKey").and_then(|value| value.as_bool()).unwrap_or(false)
    }

    fn apply_saved_providers(&mut self) {
        let provider = self.settings_status["tts"]["provider"].as_str().unwrap_or("local").to_string();
        self.settings.provider = provider;
        self.chat_provider = self.settings_status["chat"]["provider"].as_str().unwrap_or("openai").to_string();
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
        self.custom_voice = self.settings_status["tts"]["customVoice"].as_str().unwrap_or("").to_string();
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
        let last = self.paper.as_ref().map(|paper| paper.pages.len().saturating_sub(1)).unwrap_or(0);
        self.page = page.min(last);
        self.page_draft = (self.page + 1).to_string();
        self.scroll_to_page = Some(self.page);
    }

    fn select_highlight_at(&mut self, word_index: usize) {
        let Some(paper) = self.paper.as_ref() else { return };
        let offsets = word_offsets(&paper.words);
        let Some((start, end)) = offsets.get(word_index).copied() else { return };
        let found = paper_highlights(&self.annotation_state, &self.paper_id)
            .into_iter()
            .find(|item| {
                let from = item.get("start").and_then(|value| value.as_u64()).unwrap_or(0) as usize;
                let to = item.get("end").and_then(|value| value.as_u64()).unwrap_or(0) as usize;
                start < to && from < end
            })
            .and_then(|item| item.get("id").and_then(|value| value.as_str()).map(|id| id.to_string()));
        if let Some(id) = found {
            self.active_highlight = id;
            self.show_notes = true;
            self.show_details = false;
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
        if let Some(items) = self.annotation_state.get_mut("comments").and_then(|value| value.as_array_mut()) {
            items.push(comment);
        } else {
            self.annotation_state["comments"] = json!([comment]);
        }
        self.save_annotations();
        self.comment_draft.clear();
    }

    fn finish_region(&mut self, words: &[crate::desktop::pdf::PlacedWord]) {
        let Some((page, x0, y0, x1, y1)) = self.region else { return };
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
                word.page == page && word.x < right && word.x + word.w > left && word.y < bottom && word.y + word.h > top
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

fn skipped_front_matter(words: &[SpeechWord], index: usize) -> bool {
    front_matter_range(words)
        .map(|front| index >= front.title_end && index < front.abstract_index)
        .unwrap_or(false)
}

fn default_voice(provider: &str, engine: &str) -> String {
    speech_voices(provider, engine)
        .first()
        .map(|(id, _)| (*id).to_string())
        .unwrap_or_else(|| "af_heart".into())
}

fn voice_label(provider: &str, voice: &str) -> String {
    speech_voices(provider, "")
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
                .map(|comment| comment.get("body").and_then(|value| value.as_str()).unwrap_or("").to_string())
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

// Keep FrontMatterRange referenced through speech planning helpers.
#[allow(dead_code)]
fn _front(words: &[crate::speech_skip::SpeechWord]) {
    let _ = front_matter_range(words);
}
