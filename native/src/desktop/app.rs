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
use crate::speech_plan::{highlight_role, index_for_time, readable_word_count, skip_seconds};
use crate::speech_skip::{body_word_count, front_matter_range};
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
        self.tick_playback();
        if self.playing || self.generating {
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
            .exact_size(280.0)
            .show(ui, |ui| {
                ui.heading("Read aloud");
                ui.label("Engine");
                egui::ComboBox::from_id_salt("engine")
                    .selected_text(&self.settings.engine)
                    .show_ui(ui, |ui| {
                        for engine in ["kokoro", "phonon", "pocket"] {
                            ui.selectable_value(&mut self.settings.engine, engine.to_string(), engine);
                        }
                    });
                ui.label("Voice");
                egui::ComboBox::from_id_salt("voice")
                    .selected_text(&self.settings.voice)
                    .show_ui(ui, |ui| {
                        for voice in KOKORO_FALLBACK_VOICES {
                            ui.selectable_value(&mut self.settings.voice, voice.to_string(), *voice);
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
                if !self.kokoro_ready() {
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
                ui.label("Ask the paper");
                ui.text_edit_multiline(&mut self.chat_question);
                if ui.button("Ask").clicked() {
                    self.ask_paper();
                }
                if !self.chat_answer.is_empty() {
                    ui.label(&self.chat_answer);
                }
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
            ui.label("Drag across words to select them, then Highlight. Double-click a word to jump read-aloud.");
            egui::ScrollArea::both().show(ui, |ui| {
                let Some(paper) = self.paper.as_ref() else {
                    ui.label("Open a paper to read.");
                    return;
                };
                let words = paper.words.clone();
                let offsets = word_offsets(&words);
                let saved = paper_highlights(&self.annotation_state, &self.paper_id)
                    .into_iter()
                    .filter_map(|item| {
                        let start = item.get("start").and_then(|value| value.as_u64())? as usize;
                        let end = item.get("end").and_then(|value| value.as_u64())? as usize;
                        let color = item.get("color").and_then(|value| value.as_str()).unwrap_or("yellow").to_string();
                        Some((words_overlapping(&offsets, start, end), color))
                    })
                    .collect::<Vec<_>>();
                let mut jump = None;
                let mut drag_word = None;
                for page_index in 0..self.textures.len() {
                    let native = self.textures[page_index].resolution_vec2();
                    let fit = (ui.available_width() / native.x).min(1.0);
                    let size = native * fit;
                    let response = ui.add(
                        egui::Image::from_texture(&self.textures[page_index])
                            .sense(Sense::click_and_drag())
                            .fit_to_exact_size(size),
                    );
                    let rect = response.rect;
                    let point = |pointer: egui::Pos2| {
                        ((pointer.x - rect.left()) / fit, (pointer.y - rect.top()) / fit)
                    };
                    if let Some(pointer) = response.interact_pointer_pos() {
                        let (x, y) = point(pointer);
                        if response.double_clicked() {
                            if let Some(index) = word_at(&words, page_index, x, y) {
                                jump = Some(index);
                            }
                        } else if response.dragged() || response.drag_started() {
                            if let Some(index) = word_at(&words, page_index, x, y) {
                                drag_word = Some(index);
                            }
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
                    for (indices, color_name) in &saved {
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
                        let role = highlight_role(index, self.active_word);
                        if role.is_empty() {
                            continue;
                        }
                        let color = if role == "active" {
                            Color32::from_rgba_unmultiplied(255, 204, 0, 122)
                        } else {
                            Color32::from_rgba_unmultiplied(255, 230, 140, 70)
                        };
                        paint_word(index, color);
                    }
                    if let Some(target) = self.scroll_to_word {
                        if words.get(target).map(|word| word.page) == Some(page_index) {
                            let word = &words[target];
                            ui.scroll_to_rect(
                                egui::Rect::from_min_size(
                                    rect.left_top() + Vec2::new(word.x * fit, word.y * fit),
                                    Vec2::new(word.w * fit, word.h * fit),
                                ),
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
                if let Some(index) = jump {
                    self.jump_to(index);
                }
                self.scroll_to_word = None;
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

    fn ask_paper(&mut self) {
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
        let secrets = self.load_secrets();
        match self.runtime.block_on(ask_paper(
            &json!({ "question": self.chat_question, "paperText": paper_text }),
            &secrets,
        )) {
            Ok(answer) => self.chat_answer = answer,
            Err(error) => self.chat_answer = error,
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
        let highlights = paper_highlights(&self.annotation_state, &self.paper_id)
            .into_iter()
            .map(|item| item.get("text").and_then(|value| value.as_str()).unwrap_or("").to_string())
            .collect::<Vec<_>>();
        if !highlights.is_empty() {
            ui.separator();
            ui.label("Highlights");
            for text in highlights {
                ui.label(text);
            }
        }
        ui.separator();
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
        let labels = [
            ("Speech ElevenLabs key", 0usize, "tts", "elevenlabs"),
            ("Speech Gradium key", 1, "tts", "gradium"),
            ("Speech OpenAI key", 2, "tts", "openai"),
            ("Chat OpenAI key", 3, "chat", "openai"),
        ];
        for (label, index, _group, _id) in labels {
            ui.label(label);
            ui.add(egui::TextEdit::singleline(&mut self.key_drafts[index]).password(true));
        }
        if ui.button("Save keys").clicked() {
            let keys = &self.keys;
            let payload = json!({
                "tts": {
                    "providers": {
                        "elevenlabs": { "key": self.key_drafts[0] },
                        "gradium": { "key": self.key_drafts[1] },
                        "openai": { "key": self.key_drafts[2] },
                    }
                },
                "chat": {
                    "providers": {
                        "openai": { "key": self.key_drafts[3] }
                    }
                }
            });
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
                    self.status = "Settings saved.".into();
                }
                Err(error) => self.status = error,
            }
        }
        ui.label(format!(
            "ElevenLabs saved: {}",
            self.settings_status["tts"]["providers"]["elevenlabs"]["hasKey"]
                .as_bool()
                .unwrap_or(false)
        ));
    }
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
