let wasm_bindgen = (function(exports) {
    let script_src;
    if (typeof document !== 'undefined' && document.currentScript !== null) {
        script_src = new URL(document.currentScript.src, location.href).toString();
    }

    /**
     * @param {any} words_js
     * @param {any} speech_js
     * @param {number} spoken_limit
     * @param {any} front_js
     * @returns {any}
     */
    function alignSpeechToDisplay(words_js, speech_js, spoken_limit, front_js) {
        const ret = wasm.alignSpeechToDisplay(words_js, speech_js, spoken_limit, front_js);
        return ret;
    }
    exports.alignSpeechToDisplay = alignSpeechToDisplay;

    /**
     * @param {any} words_js
     * @param {any} range_js
     * @param {any} source_js
     * @param {number} buffer_duration
     * @param {number} engine_duration
     * @returns {any}
     */
    function alignTimingsToRange(words_js, range_js, source_js, buffer_duration, engine_duration) {
        const ret = wasm.alignTimingsToRange(words_js, range_js, source_js, buffer_duration, engine_duration);
        return ret;
    }
    exports.alignTimingsToRange = alignTimingsToRange;

    /**
     * @param {any} words_js
     * @returns {any}
     */
    function assignWordLines(words_js) {
        const ret = wasm.assignWordLines(words_js);
        return ret;
    }
    exports.assignWordLines = assignWordLines;

    /**
     * @param {any} words_js
     * @returns {number}
     */
    function bodyFontSize(words_js) {
        const ret = wasm.bodyFontSize(words_js);
        return ret;
    }
    exports.bodyFontSize = bodyFontSize;

    /**
     * @param {any} words_js
     * @returns {number}
     */
    function bodyWordCount(words_js) {
        const ret = wasm.bodyWordCount(words_js);
        return ret >>> 0;
    }
    exports.bodyWordCount = bodyWordCount;

    /**
     * @param {any} ranges_js
     * @param {number} word_index
     * @returns {number}
     */
    function chunkIndexForWord(ranges_js, word_index) {
        const ret = wasm.chunkIndexForWord(ranges_js, word_index);
        return ret;
    }
    exports.chunkIndexForWord = chunkIndexForWord;

    /**
     * @param {any} words_js
     * @returns {any}
     */
    function detectPdfHeadingRanges(words_js) {
        const ret = wasm.detectPdfHeadingRanges(words_js);
        return ret;
    }
    exports.detectPdfHeadingRanges = detectPdfHeadingRanges;

    /**
     * @param {string} text
     * @param {string} next
     * @returns {boolean}
     */
    function endsSpokenSentence(text, next) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(next, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.endsSpokenSentence(ptr0, len0, ptr1, len1);
        return ret !== 0;
    }
    exports.endsSpokenSentence = endsSpokenSentence;

    /**
     * @param {any} pages_js
     * @returns {any}
     */
    function extractCitationDetails(pages_js) {
        const ret = wasm.extractCitationDetails(pages_js);
        return ret;
    }
    exports.extractCitationDetails = extractCitationDetails;

    /**
     * @param {any} ranges_js
     * @param {number} limit
     * @param {any} front_js
     * @returns {any}
     */
    function filterHeadingRanges(ranges_js, limit, front_js) {
        const ret = wasm.filterHeadingRanges(ranges_js, limit, front_js);
        return ret;
    }
    exports.filterHeadingRanges = filterHeadingRanges;

    /**
     * @param {any} words_js
     * @param {any} headings_js
     * @returns {any}
     */
    function findHeadingRangesInWords(words_js, headings_js) {
        const ret = wasm.findHeadingRangesInWords(words_js, headings_js);
        return ret;
    }
    exports.findHeadingRangesInWords = findHeadingRangesInWords;

    /**
     * @param {string} text
     * @param {string} query
     * @returns {any}
     */
    function findSearchMatches(text, query) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(query, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.findSearchMatches(ptr0, len0, ptr1, len1);
        return ret;
    }
    exports.findSearchMatches = findSearchMatches;

    /**
     * @param {any} words_js
     * @returns {any}
     */
    function frontMatterRange(words_js) {
        const ret = wasm.frontMatterRange(words_js);
        return ret;
    }
    exports.frontMatterRange = frontMatterRange;

    /**
     * @param {string} text
     * @returns {string}
     */
    function hashSpeechText(text) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.hashSpeechText(ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    exports.hashSpeechText = hashSpeechText;

    /**
     * @param {number} pace
     * @param {number} min
     * @param {number} max
     * @returns {number}
     */
    function headingPace(pace, min, max) {
        const ret = wasm.headingPace(pace, min, max);
        return ret;
    }
    exports.headingPace = headingPace;

    /**
     * @returns {number}
     */
    function headingPaceScale() {
        const ret = wasm.headingPaceScale();
        return ret;
    }
    exports.headingPaceScale = headingPaceScale;

    /**
     * @returns {number}
     */
    function headingPauseSeconds() {
        const ret = wasm.headingPauseSeconds();
        return ret;
    }
    exports.headingPauseSeconds = headingPauseSeconds;

    /**
     * @param {any} ranges_js
     * @param {number} index
     * @returns {any}
     */
    function headingRangeAt(ranges_js, index) {
        const ret = wasm.headingRangeAt(ranges_js, index);
        return ret;
    }
    exports.headingRangeAt = headingRangeAt;

    /**
     * @param {any} ranges_js
     * @param {number} index
     * @returns {boolean}
     */
    function headingStartsInside(ranges_js, index) {
        const ret = wasm.headingStartsInside(ranges_js, index);
        return ret !== 0;
    }
    exports.headingStartsInside = headingStartsInside;

    /**
     * @param {any} timings_js
     * @param {number} time
     * @returns {number}
     */
    function indexForTime(timings_js, time) {
        const ret = wasm.indexForTime(timings_js, time);
        return ret;
    }
    exports.indexForTime = indexForTime;

    /**
     * @param {any} ranges_js
     * @param {any} map_js
     * @param {number} display_count
     * @returns {any}
     */
    function mapSpeechRangesToDisplay(ranges_js, map_js, display_count) {
        const ret = wasm.mapSpeechRangesToDisplay(ranges_js, map_js, display_count);
        return ret;
    }
    exports.mapSpeechRangesToDisplay = mapSpeechRangesToDisplay;

    /**
     * @param {any} timings_js
     * @param {number} time
     * @param {number} duration
     * @returns {number}
     */
    function nextWordChange(timings_js, time, duration) {
        const ret = wasm.nextWordChange(timings_js, time, duration);
        return ret;
    }
    exports.nextWordChange = nextWordChange;

    /**
     * @param {string} query
     * @returns {string}
     */
    function normalizeSearchQuery(query) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(query, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.normalizeSearchQuery(ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    exports.normalizeSearchQuery = normalizeSearchQuery;

    /**
     * @param {any} timings_js
     * @param {number} word_index
     * @returns {number}
     */
    function offsetForWord(timings_js, word_index) {
        const ret = wasm.offsetForWord(timings_js, word_index);
        return ret;
    }
    exports.offsetForWord = offsetForWord;

    /**
     * @param {string} provider
     * @param {string} engine
     * @returns {any}
     */
    function paceRange(provider, engine) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(provider, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(engine, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.paceRange(ptr0, len0, ptr1, len1);
        return ret;
    }
    exports.paceRange = paceRange;

    /**
     * @param {string} text
     * @returns {any}
     */
    function parseReferenceFields(text) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.parseReferenceFields(ptr0, len0);
        return ret;
    }
    exports.parseReferenceFields = parseReferenceFields;

    /**
     * @param {number} play_id
     * @param {number} token
     * @param {number} chunk_count
     * @param {number} chunk_index
     * @param {number} offset
     * @param {any} ready_js
     * @returns {any}
     */
    function playbackBegin(play_id, token, chunk_count, chunk_index, offset, ready_js) {
        const ret = wasm.playbackBegin(play_id, token, chunk_count, chunk_index, offset, ready_js);
        return ret;
    }
    exports.playbackBegin = playbackBegin;

    /**
     * @param {number} play_id
     * @param {number} token
     * @param {string} kind
     * @returns {any}
     */
    function playbackEvent(play_id, token, kind) {
        const val2 = +play_id;
        const val3 = +token;
        const ptr0 = passStringToWasm0(kind, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.playbackEvent(val2, val3, ptr0, len0);
        return ret;
    }
    exports.playbackEvent = playbackEvent;

    /**
     * @param {number} index
     */
    function playbackMarkReady(index) {
        wasm.playbackMarkReady(index);
    }
    exports.playbackMarkReady = playbackMarkReady;

    function playbackPause() {
        wasm.playbackPause();
    }
    exports.playbackPause = playbackPause;

    /**
     * @returns {number}
     */
    function playbackPrefetchIndex() {
        const ret = wasm.playbackPrefetchIndex();
        return ret;
    }
    exports.playbackPrefetchIndex = playbackPrefetchIndex;

    function playbackResume() {
        wasm.playbackResume();
    }
    exports.playbackResume = playbackResume;

    /**
     * @param {any} words_js
     * @param {number} start
     * @param {number} end
     * @param {any} speech_js
     * @param {any} map_js
     * @returns {string}
     */
    function rangeSpeechText(words_js, start, end, speech_js, map_js) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.rangeSpeechText(words_js, start, end, speech_js, map_js);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    exports.rangeSpeechText = rangeSpeechText;

    /**
     * @param {string} text
     * @param {number} start
     * @param {number} end
     * @param {number} radius
     * @returns {string}
     */
    function searchSnippetAround(text, start, end, radius) {
        let deferred5_0;
        let deferred5_1;
        try {
            const val2 = +start;
            const val3 = +end;
            const val4 = +radius;
            const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.searchSnippetAround(ptr0, len0, val2, val3, val4);
            deferred5_0 = ret[0];
            deferred5_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
        }
    }
    exports.searchSnippetAround = searchSnippetAround;

    /**
     * @param {any} words_js
     * @param {number} limit
     * @param {number} from_index
     * @param {boolean} skip_authors
     * @param {any} front_js
     * @param {any} headings_js
     * @returns {any}
     */
    function sentenceRanges(words_js, limit, from_index, skip_authors, front_js, headings_js) {
        const ret = wasm.sentenceRanges(words_js, limit, from_index, skip_authors, front_js, headings_js);
        return ret;
    }
    exports.sentenceRanges = sentenceRanges;

    /**
     * @param {string} provider
     * @param {string} engine
     * @param {string} voice
     * @param {string} pace
     * @param {string} source
     * @returns {string}
     */
    function settingsFingerprint(provider, engine, voice, pace, source) {
        let deferred6_0;
        let deferred6_1;
        try {
            let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
            try {
                ptr0 = passStringToWasm0(provider, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passStringToWasm0(engine, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len1 = WASM_VECTOR_LEN;
                ptr2 = passStringToWasm0(voice, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len2 = WASM_VECTOR_LEN;
                ptr3 = passStringToWasm0(pace, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len3 = WASM_VECTOR_LEN;
                ptr4 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len4 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 1, 1); }
                if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
                if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.settingsFingerprint(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
            deferred6_0 = ret[0];
            deferred6_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred6_0, deferred6_1, 1);
        }
    }
    exports.settingsFingerprint = settingsFingerprint;

    /**
     * @param {any} timings_js
     * @param {number} lead_seconds
     * @returns {any}
     */
    function shiftTimings(timings_js, lead_seconds) {
        const ret = wasm.shiftTimings(timings_js, lead_seconds);
        return ret;
    }
    exports.shiftTimings = shiftTimings;

    /**
     * @param {any} words_js
     * @returns {any}
     */
    function skipFrontMatterWords(words_js) {
        const ret = wasm.skipFrontMatterWords(words_js);
        return ret;
    }
    exports.skipFrontMatterWords = skipFrontMatterWords;

    /**
     * @param {any} words_js
     * @returns {any}
     */
    function skipTrailingWords(words_js) {
        const ret = wasm.skipTrailingWords(words_js);
        return ret;
    }
    exports.skipTrailingWords = skipTrailingWords;

    /**
     * @param {any} map_js
     * @param {number} speech_len
     * @param {number} display_index
     * @returns {number}
     */
    function speechIndexForDisplay(map_js, speech_len, display_index) {
        const ret = wasm.speechIndexForDisplay(map_js, speech_len, display_index);
        return ret >>> 0;
    }
    exports.speechIndexForDisplay = speechIndexForDisplay;

    /**
     * @param {any} words_js
     * @param {any} speech_js
     * @param {number} limit
     * @param {any} front_js
     * @returns {string}
     */
    function speechTextKey(words_js, speech_js, limit, front_js) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.speechTextKey(words_js, speech_js, limit, front_js);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    exports.speechTextKey = speechTextKey;

    /**
     * @param {string} html
     * @returns {string}
     */
    function stripFrontMatterHtml(html) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(html, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.stripFrontMatterHtml(ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    exports.stripFrontMatterHtml = stripFrontMatterHtml;

    /**
     * @param {string} text
     * @returns {string}
     */
    function stripSpeechText(text) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.stripSpeechText(ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    exports.stripSpeechText = stripSpeechText;

    /**
     * @param {string} html
     * @returns {string}
     */
    function stripTrailingHtml(html) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(html, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.stripTrailingHtml(ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    exports.stripTrailingHtml = stripTrailingHtml;

    /**
     * @param {string} text
     * @returns {string}
     */
    function stripTrailingSpeechText(text) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.stripTrailingSpeechText(ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    exports.stripTrailingSpeechText = stripTrailingSpeechText;

    /**
     * @param {string} text
     * @returns {string}
     */
    function toLatex(text) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.toLatex(ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    exports.toLatex = toLatex;
    function __wbg_get_imports() {
        const import0 = {
            __proto__: null,
            __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
                const ret = Error(getStringFromWasm0(arg0, arg1));
                return ret;
            },
            __wbg_Number_ff192a72a0dcdf6d: function(arg0) {
                const ret = Number(arg0);
                return ret;
            },
            __wbg___wbindgen_bigint_get_as_i64_11da4b52cd0aedef: function(arg0, arg1) {
                const v = arg1;
                const ret = typeof(v) === 'bigint' ? v : undefined;
                getDataViewMemory0().setBigInt64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? BigInt(0) : ret, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
            },
            __wbg___wbindgen_boolean_get_4f1baf9a00be3c74: function(arg0) {
                const v = arg0;
                const ret = typeof(v) === 'boolean' ? v : undefined;
                return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
            },
            __wbg___wbindgen_debug_string_f249a2a76caa9a55: function(arg0, arg1) {
                const ret = debugString(arg1);
                const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                const len1 = WASM_VECTOR_LEN;
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
            },
            __wbg___wbindgen_in_3f58a9d3b3a7eed2: function(arg0, arg1) {
                const ret = arg0 in arg1;
                return ret;
            },
            __wbg___wbindgen_is_bigint_5fa10641e039d3ef: function(arg0) {
                const ret = typeof(arg0) === 'bigint';
                return ret;
            },
            __wbg___wbindgen_is_function_741ff2bb612836f5: function(arg0) {
                const ret = typeof(arg0) === 'function';
                return ret;
            },
            __wbg___wbindgen_is_object_8b968c3ab8e96595: function(arg0) {
                const val = arg0;
                const ret = typeof(val) === 'object' && val !== null;
                return ret;
            },
            __wbg___wbindgen_is_string_fc456fee5d3317de: function(arg0) {
                const ret = typeof(arg0) === 'string';
                return ret;
            },
            __wbg___wbindgen_is_undefined_be5b34249ff1fc15: function(arg0) {
                const ret = arg0 === undefined;
                return ret;
            },
            __wbg___wbindgen_jsval_eq_38d7bfbe4cc84039: function(arg0, arg1) {
                const ret = arg0 === arg1;
                return ret;
            },
            __wbg___wbindgen_jsval_loose_eq_b2f214e2e4b30e36: function(arg0, arg1) {
                const ret = arg0 == arg1;
                return ret;
            },
            __wbg___wbindgen_number_get_934b640d0889af78: function(arg0, arg1) {
                const obj = arg1;
                const ret = typeof(obj) === 'number' ? obj : undefined;
                getDataViewMemory0().setFloat64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
            },
            __wbg___wbindgen_string_get_7ce8eee7fd327545: function(arg0, arg1) {
                const obj = arg1;
                const ret = typeof(obj) === 'string' ? obj : undefined;
                var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                var len1 = WASM_VECTOR_LEN;
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
                getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
            },
            __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
                throw new Error(getStringFromWasm0(arg0, arg1));
            },
            __wbg_call_40b008ba32f73991: function() { return handleError(function (arg0, arg1) {
                const ret = arg0.call(arg1);
                return ret;
            }, arguments); },
            __wbg_done_57e08d0be6e30c02: function(arg0) {
                const ret = arg0.done;
                return ret;
            },
            __wbg_entries_7bb1459bd9b5c2b9: function(arg0) {
                const ret = Object.entries(arg0);
                return ret;
            },
            __wbg_get_635eea311fa1a291: function() { return handleError(function (arg0, arg1) {
                const ret = Reflect.get(arg0, arg1);
                return ret;
            }, arguments); },
            __wbg_get_d7176cfb76d71114: function(arg0, arg1) {
                const ret = arg0[arg1 >>> 0];
                return ret;
            },
            __wbg_get_unchecked_e6325ad374eff861: function(arg0, arg1) {
                const ret = arg0[arg1 >>> 0];
                return ret;
            },
            __wbg_get_with_ref_key_fc601247060b7204: function(arg0, arg1) {
                const ret = arg0[arg1];
                return ret;
            },
            __wbg_instanceof_ArrayBuffer_12cdaa4161423e6b: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof ArrayBuffer;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_instanceof_Map_0b4fc8b62e73f163: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof Map;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_instanceof_Uint8Array_d7aeb0dcb3108fea: function(arg0) {
                let result;
                try {
                    result = arg0 instanceof Uint8Array;
                } catch (_) {
                    result = false;
                }
                const ret = result;
                return ret;
            },
            __wbg_isArray_bcf1376d0d732d08: function(arg0) {
                const ret = Array.isArray(arg0);
                return ret;
            },
            __wbg_isSafeInteger_1a35ba4d31e71d38: function(arg0) {
                const ret = Number.isSafeInteger(arg0);
                return ret;
            },
            __wbg_iterator_e4c5e8f68ada7b58: function() {
                const ret = Symbol.iterator;
                return ret;
            },
            __wbg_length_186163212ffe79c3: function(arg0) {
                const ret = arg0.length;
                return ret;
            },
            __wbg_length_b03a0fabb109b1e9: function(arg0) {
                const ret = arg0.length;
                return ret;
            },
            __wbg_new_13de428334042d26: function(arg0) {
                const ret = new Uint8Array(arg0);
                return ret;
            },
            __wbg_new_37eb45aaf5eeb820: function() {
                const ret = new Array();
                return ret;
            },
            __wbg_new_7075786089b89c5e: function() {
                const ret = new Map();
                return ret;
            },
            __wbg_new_cd4348290afae586: function() {
                const ret = new Object();
                return ret;
            },
            __wbg_next_178c1651c11432b3: function(arg0) {
                const ret = arg0.next;
                return ret;
            },
            __wbg_next_af5ac6a08bb0a717: function() { return handleError(function (arg0) {
                const ret = arg0.next();
                return ret;
            }, arguments); },
            __wbg_prototypesetcall_13162965d1fe7aa3: function(arg0, arg1, arg2) {
                Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
            },
            __wbg_set_8282f7e0d2d01336: function(arg0, arg1, arg2) {
                const ret = arg0.set(arg1, arg2);
                return ret;
            },
            __wbg_set_d2d33b52458e984a: function(arg0, arg1, arg2) {
                arg0[arg1 >>> 0] = arg2;
            },
            __wbg_set_e4b9a833d288759a: function(arg0, arg1, arg2) {
                arg0[arg1] = arg2;
            },
            __wbg_value_e0f328965e184931: function(arg0) {
                const ret = arg0.value;
                return ret;
            },
            __wbindgen_generic_0000000000000001: function(arg0) {
                // Cast intrinsic for `F64 -> Externref`.
                const ret = arg0;
                return ret;
            },
            __wbindgen_generic_0000000000000002: function(arg0) {
                // Cast intrinsic for `I64 -> Externref`.
                const ret = arg0;
                return ret;
            },
            __wbindgen_generic_0000000000000003: function(arg0, arg1) {
                // Cast intrinsic for `Ref(String) -> Externref`.
                const ret = getStringFromWasm0(arg0, arg1);
                return ret;
            },
            __wbindgen_generic_0000000000000004: function(arg0) {
                // Cast intrinsic for `U64 -> Externref`.
                const ret = BigInt.asUintN(64, arg0);
                return ret;
            },
            __wbindgen_init_externref_table: function() {
                const table = wasm.__wbindgen_externrefs;
                table.set(0, undefined);
                table.set(1024, undefined);
                table.set(1025, null);
                table.set(1026, true);
                table.set(1027, false);
            },
        };
        return {
            __proto__: null,
            "./speech-logic_bg.js": import0,
        };
    }

    function addToExternrefTable0(obj) {
        const idx = wasm.__externref_table_alloc();
        wasm.__wbindgen_externrefs.set(idx, obj);
        return idx;
    }

    function debugString(val) {
        switch (typeof val) {
            // primitive types
            case 'number':
            case 'boolean':
            case 'undefined':
            return `${val}`;
            case 'string':
            return JSON.stringify(val);
            case 'bigint':
            return `${val}n`;
            case 'symbol':
            return val.description !== undefined
                ? `Symbol(${val.description})`
                : 'Symbol';
            case 'function':
            return typeof val.name === 'string' && val.name !== ''
                ? `Function(${val.name})`
                : 'Function';
            case 'object': {
                if (val === null) {
                    return 'null';
                }
                // objects
                if (Array.isArray(val)) {
                    return '[' + Array.from(val, debugString).join(', ') + ']';
                }
                // errors
                if (val instanceof Error) {
                    return `${val.name}: ${val.message}\n${val.stack}`;
                }

                const toStringOutput = toString.call(val);
                // Test for built-in
                const className = /\[object ([^\]]+)\]/.exec(toStringOutput)?.[1];

                // Failed to match the standard '[object ClassName]'
                if (className === undefined) {
                    return toStringOutput;
                }
                if (className === 'Object') {
                    // we're a user defined class or Object
                    // JSON.stringify avoids problems with cycles, and is generally much
                    // easier than looping through ownProperties of `val`.
                    try {
                        return 'Object(' + JSON.stringify(val) + ')';
                    } catch (_) {
                        return 'Object';
                    }
                }
                // TODO we could test for more things here, like `Set`s and `Map`s.
                return className;
            }
            // Per MDN: 'This list of values is exhaustive.'
            // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/typeof#description
        }
    }

    function getArrayU8FromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
    }

    let cachedDataViewMemory0 = null;
    function getDataViewMemory0() {
        if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
            cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
        }
        return cachedDataViewMemory0;
    }

    function getStringFromWasm0(ptr, len) {
        ptr = ptr >>> 0;
        return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
    }

    let cachedUint8ArrayMemory0 = null;
    function getUint8ArrayMemory0() {
        if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
            cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
        }
        return cachedUint8ArrayMemory0;
    }

    function handleError(f, args) {
        try {
            return f.apply(this, args);
        } catch (e) {
            const idx = addToExternrefTable0(e);
            wasm.__wbindgen_exn_store(idx);
        }
    }

    function isLikeNone(x) {
        return x === undefined || x === null;
    }

    function passStringToWasm0(arg, malloc, realloc) {
        if (realloc === undefined) {
            const buf = cachedTextEncoder.encode(arg);
            const ptr = malloc(buf.length, 1) >>> 0;
            getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
            WASM_VECTOR_LEN = buf.length;
            return ptr;
        }

        let len = arg.length;
        let ptr = malloc(len, 1) >>> 0;

        const mem = getUint8ArrayMemory0();

        let offset = 0;

        for (; offset < len; offset++) {
            const code = arg.charCodeAt(offset);
            if (code > 0x7F) break;
            mem[ptr + offset] = code;
        }
        if (offset !== len) {
            if (offset !== 0) {
                arg = arg.slice(offset);
            }
            ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
            const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
            const ret = cachedTextEncoder.encodeInto(arg, view);

            offset += ret.written;
            ptr = realloc(ptr, len, offset, 1) >>> 0;
        }

        WASM_VECTOR_LEN = offset;
        return ptr;
    }

    let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
    cachedTextDecoder.decode();
    function decodeText(bytes) {
        return cachedTextDecoder.decode(bytes);
    }

    const cachedTextEncoder = new TextEncoder();

    if (!('encodeInto' in cachedTextEncoder)) {
        cachedTextEncoder.encodeInto = function (arg, view) {
            const buf = cachedTextEncoder.encode(arg);
            view.set(buf);
            return {
                read: arg.length,
                written: buf.length
            };
        };
    }

    let WASM_VECTOR_LEN = 0;

    let wasmModule, wasmInstance, wasm;
    function __wbg_finalize_init(instance, module) {
        wasmInstance = instance;
        wasm = instance.exports;
        wasmModule = module;
        cachedDataViewMemory0 = null;
        cachedUint8ArrayMemory0 = null;
        wasm.__wbindgen_start();
        return wasm;
    }

    async function __wbg_load(module, imports) {
        if (typeof Response === 'function' && module instanceof Response) {
            if (!module.ok) {
                throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
            }

            if (typeof WebAssembly.instantiateStreaming === 'function') {
                try {
                    return await WebAssembly.instantiateStreaming(module, imports);
                } catch (e) {
                    const validResponse = expectedResponseType(module.type);

                    if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                        console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                    } else { throw e; }
                }
            }

            const bytes = await module.arrayBuffer();
            return await WebAssembly.instantiate(bytes, imports);
        } else {
            const instance = await WebAssembly.instantiate(module, imports);

            if (instance instanceof WebAssembly.Instance) {
                return { instance, module };
            } else {
                return instance;
            }
        }

        function expectedResponseType(type) {
            switch (type) {
                case 'basic': case 'cors': case 'default': return true;
            }
            return false;
        }
    }

    function initSync(module) {
        if (wasm !== undefined) return wasm;


        if (module !== undefined) {
            if (Object.getPrototypeOf(module) === Object.prototype) {
                ({module} = module)
            } else {
                console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
            }
        }

        const imports = __wbg_get_imports();
        if (!(module instanceof WebAssembly.Module)) {
            module = new WebAssembly.Module(module);
        }
        const instance = new WebAssembly.Instance(module, imports);
        return __wbg_finalize_init(instance, module);
    }

    let __wbg_init_promise;
    async function __wbg_init(module_or_path) {
        if (wasm !== undefined) return wasm;
        if (__wbg_init_promise === undefined) {
            __wbg_init_promise = __wbg_init_once(module_or_path);
            __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
        }
        return __wbg_init_promise;
    }

    async function __wbg_init_once(module_or_path) {

        if (module_or_path !== undefined) {
            if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
                ({module_or_path} = module_or_path)
            } else {
                console.warn('using deprecated parameters for the initialization function; pass a single object instead')
            }
        }

        if (module_or_path === undefined && script_src !== undefined) {
            module_or_path = script_src.replace(/\.js$/, "_bg.wasm");
        }
        const imports = __wbg_get_imports();

        if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
            module_or_path = fetch(module_or_path);
        }

        const { instance, module } = await __wbg_load(await module_or_path, imports);

        return __wbg_finalize_init(instance, module);
    }

    return Object.assign(__wbg_init, { initSync }, exports);
})({ __proto__: null });
