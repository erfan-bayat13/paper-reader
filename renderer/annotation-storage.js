/**
 * Renderer annotation cache.
 * Loads notes and highlights from local storage on startup and writes
 * every change back so annotations survive app restarts.
 */
(function (global) {
  'use strict';

  var LOCAL_STORAGE_KEY = 'paper-reader.annotations';
  var DEFAULT_PAPER_ID = 'default';
  var listeners = [];
  var state = emptyState();
  var readyPromise = null;
  var saveChain = Promise.resolve();

  function emptyState() {
    return {
      version: 1,
      notes: [],
      highlights: [],
      comments: [],
      explanations: [],
    };
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function createId(prefix) {
    return (
      prefix +
      '-' +
      Date.now().toString(36) +
      '-' +
      Math.random().toString(36).slice(2, 8)
    );
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function paperIdOf(value) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
    return DEFAULT_PAPER_ID;
  }

  function hasNativeStore() {
    return Boolean(
      global.paperReader &&
        global.paperReader.annotations &&
        typeof global.paperReader.annotations.load === 'function' &&
        typeof global.paperReader.annotations.save === 'function'
    );
  }

  function readLocalStorage() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(LOCAL_STORAGE_KEY);
      if (!raw) {
        return emptyState();
      }
      var parsed = JSON.parse(raw);
      return {
        version: 1,
        notes: Array.isArray(parsed.notes) ? parsed.notes : [],
        highlights: Array.isArray(parsed.highlights) ? parsed.highlights : [],
        comments: Array.isArray(parsed.comments) ? parsed.comments : [],
        explanations: Array.isArray(parsed.explanations) ? parsed.explanations : [],
      };
    } catch (_error) {
      return emptyState();
    }
  }

  function writeLocalStorage(nextState) {
    if (!global.localStorage) {
      return;
    }
    global.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(nextState));
  }

  function notify() {
    var snapshot = getState();
    listeners.slice().forEach(function (listener) {
      try {
        listener(snapshot);
      } catch (_error) {
        // Keep other listeners running if one view throws.
      }
    });
  }

  function persist() {
    var snapshot = clone(state);
    saveChain = saveChain
      .catch(function () {
        return undefined;
      })
      .then(function () {
        if (hasNativeStore()) {
          return global.paperReader.annotations.save(snapshot).then(function (saved) {
            if (saved && Array.isArray(saved.notes) && Array.isArray(saved.highlights)) {
              state = {
                version: 1,
                notes: saved.notes,
                highlights: saved.highlights,
                comments: Array.isArray(saved.comments) ? saved.comments : [],
                explanations: Array.isArray(saved.explanations) ? saved.explanations : [],
              };
            }
            return getState();
          });
        }
        writeLocalStorage(snapshot);
        return getState();
      });
    return saveChain;
  }

  function getState() {
    return clone(state);
  }

  function load() {
    if (readyPromise) {
      return readyPromise;
    }
    readyPromise = Promise.resolve()
      .then(function () {
        if (hasNativeStore()) {
          return global.paperReader.annotations.load();
        }
        return readLocalStorage();
      })
      .then(function (loaded) {
        state = {
          version: 1,
          notes: loaded && Array.isArray(loaded.notes) ? loaded.notes : [],
          highlights: loaded && Array.isArray(loaded.highlights) ? loaded.highlights : [],
          comments: loaded && Array.isArray(loaded.comments) ? loaded.comments : [],
          explanations: loaded && Array.isArray(loaded.explanations) ? loaded.explanations : [],
        };
        notify();
        return getState();
      })
      .catch(function () {
        state = emptyState();
        notify();
        return getState();
      });
    return readyPromise;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      return function () {};
    }
    listeners.push(listener);
    return function unsubscribe() {
      listeners = listeners.filter(function (item) {
        return item !== listener;
      });
    };
  }

  function addNote(input) {
    var body = input && typeof input.body === 'string' ? input.body.trim() : '';
    if (!body) {
      return Promise.reject(new Error('Note text is required'));
    }
    var note = {
      id: createId('note'),
      paperId: paperIdOf(input && input.paperId),
      body: body,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    state.notes = state.notes.concat([note]);
    notify();
    return persist().then(function () {
      return clone(note);
    });
  }

  function updateNote(id, body) {
    var nextBody = typeof body === 'string' ? body.trim() : '';
    if (!id || !nextBody) {
      return Promise.reject(new Error('Note text is required'));
    }
    var found = false;
    state.notes = state.notes.map(function (note) {
      if (note.id !== id) {
        return note;
      }
      found = true;
      return {
        id: note.id,
        paperId: note.paperId,
        body: nextBody,
        createdAt: note.createdAt,
        updatedAt: nowIso(),
      };
    });
    if (!found) {
      return Promise.reject(new Error('Note not found'));
    }
    notify();
    return persist();
  }

  function removeNote(id) {
    state.notes = state.notes.filter(function (note) {
      return note.id !== id;
    });
    notify();
    return persist();
  }

  function addHighlight(input) {
    var text = input && typeof input.text === 'string' ? input.text.trim() : '';
    if (!text) {
      return Promise.reject(new Error('Highlight text is required'));
    }
    var highlight = {
      id: createId('hl'),
      paperId: paperIdOf(input && input.paperId),
      text: text,
      color: (input && input.color) || 'yellow',
      createdAt: nowIso(),
    };
    if (
      input &&
      typeof input.start === 'number' &&
      typeof input.end === 'number' &&
      input.end > input.start
    ) {
      highlight.start = Math.trunc(input.start);
      highlight.end = Math.trunc(input.end);
    }
    state.highlights = state.highlights.concat([highlight]);
    notify();
    return persist().then(function () {
      return clone(highlight);
    });
  }

  function updateHighlight(id, patch) {
    var found = null;
    state.highlights = state.highlights.map(function (highlight) {
      if (highlight.id !== id) {
        return highlight;
      }
      found = Object.assign({}, highlight);
      if (patch && typeof patch.color === 'string' && patch.color.trim()) {
        found.color = patch.color.trim().slice(0, 32);
      }
      return found;
    });
    if (!found) {
      return Promise.reject(new Error('Highlight not found'));
    }
    notify();
    return persist().then(function () {
      return clone(found);
    });
  }

  function removeHighlight(id) {
    state.highlights = state.highlights.filter(function (highlight) {
      return highlight.id !== id;
    });
    state.comments = (state.comments || []).filter(function (comment) {
      return comment.highlightId !== id;
    });
    notify();
    return persist();
  }

  function addComment(input) {
    var highlightId = input && typeof input.highlightId === 'string' ? input.highlightId.trim() : '';
    var body = input && typeof input.body === 'string' ? input.body.trim() : '';
    var highlight = (state.highlights || []).filter(function (item) {
      return item.id === highlightId;
    })[0];
    if (!highlightId || !highlight) {
      return Promise.reject(new Error('Comment requires a highlight'));
    }
    if (!body) {
      return Promise.reject(new Error('Comment text is required'));
    }
    var comment = {
      id: createId('cmt'),
      highlightId: highlightId,
      paperId: paperIdOf((input && input.paperId) || highlight.paperId),
      body: body,
      createdAt: nowIso(),
    };
    state.comments = (state.comments || []).concat([comment]);
    notify();
    return persist().then(function () {
      return clone(comment);
    });
  }

  function addExplanation(input) {
    var source = input && typeof input.source === 'string' ? input.source.trim() : '';
    var question = input && typeof input.question === 'string' ? input.question.trim() : '';
    if (!source && !question) {
      return Promise.reject(new Error('Explanation text is required'));
    }
    var explanation = {
      id: createId('exp'),
      paperId: paperIdOf(input && input.paperId),
      source: source || question,
      question: question || source,
      answer: input && typeof input.answer === 'string' ? input.answer.trim() : '',
      createdAt: nowIso(),
    };
    state.explanations = (state.explanations || []).concat([explanation]);
    notify();
    return persist().then(function () {
      return clone(explanation);
    });
  }

  function updateExplanation(id, patch) {
    var found = null;
    state.explanations = (state.explanations || []).map(function (explanation) {
      if (explanation.id !== id) return explanation;
      found = Object.assign({}, explanation);
      if (patch && typeof patch.answer === 'string') {
        found.answer = patch.answer.trim();
      }
      return found;
    });
    if (!found) {
      return Promise.reject(new Error('Explanation not found'));
    }
    notify();
    return persist().then(function () {
      return clone(found);
    });
  }

  function removeComment(id) {
    state.comments = (state.comments || []).filter(function (comment) {
      return comment.id !== id;
    });
    notify();
    return persist();
  }

  var api = {
    ready: load,
    load: load,
    getState: getState,
    subscribe: subscribe,
    addNote: addNote,
    updateNote: updateNote,
    removeNote: removeNote,
    addHighlight: addHighlight,
    updateHighlight: updateHighlight,
    removeHighlight: removeHighlight,
    addComment: addComment,
    removeComment: removeComment,
    addExplanation: addExplanation,
    updateExplanation: updateExplanation,
    defaultPaperId: DEFAULT_PAPER_ID,
    localStorageKey: LOCAL_STORAGE_KEY,
  };

  global.AnnotationStorage = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  load();
})(typeof window !== 'undefined' ? window : globalThis);
