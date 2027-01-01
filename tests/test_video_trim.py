import math
import unittest

from services.media_trim_service import build_trim_command, validate_trim_range


class MediaTrimServiceTest(unittest.TestCase):
    def test_validate_trim_range_accepts_valid_bounds(self):
        self.assertEqual(validate_trim_range(2.25, 10.5), (2.25, 10.5))
        self.assertEqual(validate_trim_range("0", "5.0", max_duration=12.0), (0.0, 5.0))
        # Clamps end to max_duration when still >= MIN_TRIM_DURATION_SEC
        self.assertEqual(validate_trim_range(1.0, 20.0, max_duration=8.5), (1.0, 8.5))

    def test_validate_trim_range_rejects_bad_inputs(self):
        cases = [
            (None, 5.0, None),
            (0.0, None, None),
            (-1.0, 5.0, None),
            (5.0, 5.0, None),
            (6.0, 3.0, None),
            (1.0, 1.2, None),
            (math.nan, 5.0, None),
            (0.0, math.inf, None),
            ("abc", 5.0, None),
            (10.0, 15.0, 8.0),
            (7.8, 10.0, 8.0),
        ]
        for start, end, max_dur in cases:
            with self.subTest(start=start, end=end, max_dur=max_dur):
                with self.assertRaises(ValueError):
                    validate_trim_range(start, end, max_duration=max_dur)

    def test_build_trim_command_reencode_and_copy(self):
        reencode_cmd = build_trim_command("ffmpeg", "in.mp4", "out.mp4", 2.0, 7.5, stream_copy=False)
        self.assertEqual(reencode_cmd[0], "ffmpeg")
        self.assertIn("-ss", reencode_cmd)
        self.assertIn("2.000", reencode_cmd)
        self.assertIn("-t", reencode_cmd)
        self.assertIn("5.500", reencode_cmd)
        self.assertIn("libx264", reencode_cmd)
        self.assertIn("yuv420p", reencode_cmd)
        self.assertIn("-vf", reencode_cmd)
        self.assertIn("scale=trunc(iw/2)*2:trunc(ih/2)*2", reencode_cmd)
        self.assertIn("+faststart", reencode_cmd)
        self.assertEqual(reencode_cmd[-1], "out.mp4")

        copy_cmd = build_trim_command("ffmpeg", "in.mov", "out.mp4", 1.5, 4.0, stream_copy=True)
        self.assertIn("copy", copy_cmd)
        self.assertNotIn("libx264", copy_cmd)


if __name__ == "__main__":
    unittest.main()
