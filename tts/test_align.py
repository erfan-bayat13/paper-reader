import unittest

from tts.align import align_words, group_phoneme_words, split_words


class Timing:
    def __init__(self, phoneme, start, end):
        self.phoneme = phoneme
        self.start = start
        self.end = end


class AlignTests(unittest.TestCase):
    def test_split_words_keeps_punctuation(self):
        self.assertEqual(split_words("Attention is all you need."), ["Attention", "is", "all", "you", "need."])

    def test_group_phoneme_words_splits_on_spaces(self):
        timings = [
            Timing("h", 0.0, 0.1),
            Timing("i", 0.1, 0.2),
            Timing(" ", 0.2, 0.25),
            Timing("n", 0.25, 0.4),
        ]
        words = group_phoneme_words(timings)
        self.assertEqual(len(words), 2)
        self.assertEqual(words[0]["start"], 0.0)
        self.assertEqual(words[1]["end"], 0.4)

    def test_align_zips_when_counts_match(self):
        spoken = [
            {"phonemes": "a", "start": 0.1, "end": 0.4},
            {"phonemes": "b", "start": 0.5, "end": 0.8},
        ]
        aligned = align_words(["Hello", "world"], spoken, 1.0)
        self.assertEqual([w["text"] for w in aligned], ["Hello", "world"])
        self.assertFalse(aligned[0]["estimated"])
        self.assertEqual(aligned[1]["start"], 0.5)

    def test_align_estimates_when_no_spoken_spans(self):
        aligned = align_words(["one", "two"], [], 2.0)
        self.assertEqual(len(aligned), 2)
        self.assertTrue(aligned[0]["estimated"])
        self.assertAlmostEqual(aligned[-1]["end"], 2.0)

    def test_align_splits_merged_spoken_group(self):
        spoken = [
            {"phonemes": "fɹʌmðə", "start": 1.0, "end": 2.0},
            {"phonemes": "peɪdʒ", "start": 2.1, "end": 2.6},
        ]

        def phonemize(word):
            return {"from": "fɹʌm", "the": "ðə", "page": "peɪdʒ"}[word]

        aligned = align_words(["from", "the", "page"], spoken, 3.0, phonemize=phonemize)
        self.assertEqual([w["text"] for w in aligned], ["from", "the", "page"])
        self.assertEqual(aligned[0]["start"], 1.0)
        self.assertEqual(aligned[1]["end"], 2.0)
        self.assertEqual(aligned[2]["start"], 2.1)
        self.assertLess(aligned[0]["end"], aligned[1]["end"])
        self.assertFalse(aligned[2]["estimated"])


if __name__ == "__main__":
    unittest.main()
