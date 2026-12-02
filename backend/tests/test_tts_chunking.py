import re
import unittest

import server


class TtsChunkingNumberTests(unittest.TestCase):
    def test_decimal_numbers_are_not_split_at_punctuation(self):
        text = (
            "на конец ноября 2026 года у его канала было около 1,37 миллиона подписчиков. "
            "Также встречаются значения 3,14 процента, 2.71 миллиона и 4,05 тысячи; "
            "описание продолжается достаточно долго, чтобы проверить разбиение без потери контекста."
        )
        chunks, remainder = server.take_tts_chunks(text, final=True, max_chars=60)
        self.assertEqual(remainder, "")
        self.assertGreater(len(chunks), 1)
        self.assertEqual(re.sub(r"\s+", " ", " ".join(chunks)).strip(), text)
        self.assertTrue(all(not re.search(r"\d[,.:]$", chunk) for chunk in chunks))
        joined = " ".join(chunks)
        for number in ("1,37", "3,14", "2.71", "4,05"):
            self.assertIn(number, joined)

    def test_first_chunk_can_end_at_early_comma_after_25_chars(self):
        text = "Это короткая законченная фраза, а остальная часть ответа идет дальше."
        chunks, remainder = server.take_tts_chunks(
            text, final=False, first_chunk_min_chars=25,
        )
        self.assertEqual(chunks[0], "Это короткая законченная фраза,")
        self.assertGreaterEqual(len(chunks[0]), 25)
        self.assertTrue(chunks[1].startswith("а остальная часть"))

    def test_abbreviation_is_not_a_sentence_boundary(self):
        text = "Это сокращение т.е. часть одного предложения, которое продолжается здесь. Потом начинается новое."
        chunks, _ = server.take_tts_chunks(text, final=True, max_chars=180)
        self.assertEqual(len(chunks), 2)
        self.assertTrue(chunks[0].endswith("здесь."))


if __name__ == "__main__":
    unittest.main(verbosity=2)
