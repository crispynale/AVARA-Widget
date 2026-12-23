import asyncio
import re
import time
import unittest

import server
import tts_engine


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

    def test_short_complete_first_sentence_emits_immediately(self):
        text = "Да, конечно. Предзащита проходит за четыре недели до основной защиты."
        chunks, _ = server.take_tts_chunks(text, final=False, first_chunk_min_chars=25)
        self.assertEqual(chunks[0], "Да, конечно.")

    def test_abbreviation_is_not_a_sentence_boundary(self):
        text = "Это сокращение т.е. часть одного предложения, которое продолжается здесь. Потом начинается новое."
        chunks, _ = server.take_tts_chunks(text, final=True, max_chars=180)
        self.assertEqual(len(chunks), 2)
        self.assertTrue(chunks[0].endswith("здесь."))


class EdgeTtsSanitizationTests(unittest.TestCase):
    def test_emotion_tags_stripped_without_eating_markdown_or_asterisks(self):
        self.assertEqual(tts_engine.prepare_edge_tts_text("*Happy* Привет!"), "Привет!")
        self.assertEqual(tts_engine.prepare_edge_tts_text("* Первый пункт списка."), "Первый пункт списка.")
        self.assertEqual(tts_engine.prepare_edge_tts_text("Это *очень* важно."), "Это очень важно.")
        self.assertEqual(tts_engine.prepare_edge_tts_text("Площадь 5 * 10 метров."), "Площадь 5 10 метров.")
        self.assertEqual(tts_engine.prepare_edge_tts_text("*Happy* 😊 ---"), "")

    def test_kazakh_only_text_is_preserved(self):
        self.assertEqual(tts_engine.prepare_edge_tts_text("әіңғүұқөһ"), "әіңғүұқөһ")
        self.assertEqual(server.strip_markdown_links_for_tts("әіңғүұқөһ"), "әіңғүұқөһ")


class EdgeTtsRecoveryAndHedgingTests(unittest.TestCase):
    def test_recovery_plan_keeps_single_voice_and_split_in_defense_mode(self):
        text = "Предварительная защита проводится за четыре недели, до основной защиты диссертации."
        defense_plan = server.build_edge_recovery_plan(text, server.EDGE_TTS_DEFAULT_VOICE, defense_mode=True)
        normal_plan = server.build_edge_recovery_plan(text, server.EDGE_TTS_DEFAULT_VOICE, defense_mode=False)
        self.assertEqual(server.EDGE_TTS_DEFAULT_VOICE, "en-US-AvaMultilingualNeural")
        self.assertEqual([stage for stage, *_ in defense_plan], ["primary", "fallback_voice", "split"])
        self.assertEqual([stage for stage, *_ in normal_plan], ["primary", "fallback_voice", "fallback_voice", "split"])
        for _, _, voice, _ in defense_plan + normal_plan:
            self.assertEqual(voice, "en-US-AvaMultilingualNeural")

    def test_hedged_fast_primary_makes_only_one_call(self):
        calls = 0

        async def _run():
            nonlocal calls

            async def factory(ev: asyncio.Event):
                nonlocal calls
                calls += 1
                await asyncio.sleep(0.02)
                ev.set()
                await asyncio.sleep(0.01)
                return [("audio-primary", [], [])]

            return await server.synthesize_edge_hedged(
                factory, first_audio_timeout_s=1.0, total_timeout_s=2.0, hedge_delay_s=0.15,
            )

        res = asyncio.run(_run())
        self.assertEqual(calls, 1)
        self.assertEqual(res[0][0], "audio-primary")

    def test_hedged_beats_stalled_primary_and_cancels_it(self):
        calls = 0
        primary_cancelled = False

        async def _run():
            nonlocal calls, primary_cancelled

            async def factory(ev: asyncio.Event):
                nonlocal calls, primary_cancelled
                calls += 1
                idx = calls
                if idx == 1:
                    try:
                        await asyncio.sleep(5.0)
                    except asyncio.CancelledError:
                        primary_cancelled = True
                        raise
                await asyncio.sleep(0.03)
                ev.set()
                return [("audio-hedge", [], [])]

            started = time.perf_counter()
            res = await server.synthesize_edge_hedged(
                factory, first_audio_timeout_s=1.0, total_timeout_s=2.0, hedge_delay_s=0.1,
            )
            return res, time.perf_counter() - started

        res, elapsed = asyncio.run(_run())
        self.assertEqual(calls, 2)
        self.assertTrue(primary_cancelled)
        self.assertEqual(res[0][0], "audio-hedge")
        self.assertLess(elapsed, 0.5)

    def test_hedged_survives_primary_error_after_hedge_starts(self):
        calls = 0

        async def _run():
            nonlocal calls

            async def factory(ev: asyncio.Event):
                nonlocal calls
                calls += 1
                if calls == 1:
                    await asyncio.sleep(0.12)
                    raise RuntimeError("ConnectionClosedBeforeAudio")
                await asyncio.sleep(0.06)
                ev.set()
                return [("audio-hedge-ok", [], [])]

            return await server.synthesize_edge_hedged(
                factory, first_audio_timeout_s=1.0, total_timeout_s=2.0, hedge_delay_s=0.08,
            )

        res = asyncio.run(_run())
        self.assertEqual(calls, 2)
        self.assertEqual(res[0][0], "audio-hedge-ok")

    def test_hedged_early_primary_failure_does_not_wait_for_hedge_delay(self):
        async def _run():
            async def factory(_ev: asyncio.Event):
                await asyncio.sleep(0.01)
                raise RuntimeError("immediate-fail")

            started = time.perf_counter()
            with self.assertRaises(RuntimeError):
                await server.synthesize_edge_hedged(
                    factory, first_audio_timeout_s=2.0, total_timeout_s=3.0, hedge_delay_s=1.0,
                )
            return time.perf_counter() - started

        elapsed = asyncio.run(_run())
        self.assertLess(elapsed, 0.3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
