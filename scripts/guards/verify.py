"""Run with python3 -B scripts/guards/verify.py."""

from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from capture import capture, check_source


class GuardTests(unittest.TestCase):
    def test_unclassified_reads_stop_preflight(self):
        with TemporaryDirectory() as tmp:
            src = Path(tmp) / "packages/example/src"
            src.mkdir(parents=True)
            (src / "config.ts").write_text(
                "env.NEW_PATH; process.env['GET']; setting('NEW_KEY');"
            )
            with self.assertRaisesRegex(ValueError, "GET, NEW_KEY, NEW_PATH"):
                check_source(Path(tmp))

    def test_fresh_fixture_captures_match(self):
        first, second = StringIO(), StringIO()
        for output in (first, second):
            with redirect_stdout(output):
                capture()
        self.assertEqual(first.getvalue().encode(), second.getvalue().encode())


if __name__ == "__main__":
    unittest.main()
