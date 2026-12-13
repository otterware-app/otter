import importlib.util
import shutil
import tempfile
import unittest
import zipfile
from pathlib import Path

PLUGIN = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("otter_release", PLUGIN / "release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "source"
        self.home = self.root / "home"
        self.target = self.home / "plugins" / "otter"
        self.output = self.root / "out"
        self.source.mkdir()
        self.home.mkdir()
        for name in release.FILES:
            shutil.copyfile(PLUGIN / name, self.source / name)
        self.package = release.build(self.source, self.output)
        self.digest = release.digest(self.package.read_bytes())
        self.contents = release.verify(self.package, self.digest)

    def test_exact_reproducible_archive(self):
        (self.source / "unrelated.txt").write_text("never ship")
        (self.source / "adapter.py").chmod(0o755)
        rebuilt = release.build(self.source, self.root / "rebuilt")
        self.assertEqual(self.package.read_bytes(), rebuilt.read_bytes())
        self.assertEqual(release.build(self.source, self.output), self.package)
        self.assertEqual(
            set(self.contents),
            {"LICENSE", "README.md", "__init__.py", "_compat.py", "adapter.py", "otter_channel.py", "plugin.yaml"},
        )
        for name, contents in self.contents.items():
            self.assertEqual(contents, (PLUGIN / name).read_bytes())
        (self.source / "adapter.py").write_text("# changed")
        with self.assertRaisesRegex(ValueError, "Bump"):
            release.build(self.source, self.output)
        self.assertEqual(release.verify(self.package, self.digest), self.contents)

    def test_checks_pin_and_rejects_an_extra_entry_even_with_a_matching_pin(self):
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            release.verify(self.package, "0" * 64)
        with zipfile.ZipFile(self.package, "a") as package:
            package.writestr("extra.py", "")
        with self.assertRaisesRegex(ValueError, "Unexpected companion files"):
            release.verify(self.package, release.digest(self.package.read_bytes()))
        self.assertFalse(self.target.exists())

    def test_switch_and_rollback_preserve_host_state_and_other_plugins(self):
        self.target.parent.mkdir()
        neighbor = self.target.parent / "other"
        neighbor.mkdir()
        state = self.home / "existing-session"
        state.write_text("unchanged")
        previous = {**self.contents, "adapter.py": b"# prior fixture"}
        old_digest = release.digest(release.archive(previous))
        release.install(previous, self.home, None)
        old = self.target.resolve()
        with self.assertRaisesRegex(ValueError, "Already installed"):
            release.install(self.contents, self.home, None)
        with self.assertRaisesRegex(ValueError, "does not match"):
            release.install(self.contents, self.home, "1" * 64)
        self.assertEqual(self.target.resolve(), old)
        release.install(self.contents, self.home, old_digest)
        self.assertEqual(self.target.resolve().name, self.digest)
        self.assertEqual((self.target / "adapter.py").read_bytes(), self.contents["adapter.py"])
        cache = old / "__pycache__"
        cache.mkdir()
        (cache / "adapter.cpython-312.pyc").write_bytes(b"stale")
        release.install(previous, self.home, self.digest)
        self.assertEqual(self.target.resolve(), old)
        self.assertFalse(cache.exists())
        self.assertTrue(neighbor.is_dir())
        self.assertEqual(state.read_text(), "unchanged")

    def test_refuses_unmanaged_or_modified_installations(self):
        self.target.mkdir(parents=True)
        with self.assertRaisesRegex(ValueError, "does not match"):
            release.install(self.contents, self.home, self.digest)
        self.assertFalse(self.target.is_symlink())
        self.target.rmdir()
        release.install(self.contents, self.home, None)
        (self.target / "adapter.py").write_text("# user changes")
        with self.assertRaisesRegex(ValueError, "modified"):
            release.install(self.contents, self.home, self.digest)
        self.assertEqual((self.target / "adapter.py").read_text(), "# user changes")

    def test_rollbacks_preserve_unknown_cache_entries_and_refuse_to_activate(self):
        release.install(self.contents, self.home, None)
        cache = self.target.resolve() / "__pycache__"
        cache.mkdir()
        (cache / "unknown").write_text("leave intact")
        previous = {**self.contents, "adapter.py": b"# prior fixture"}
        old_digest = release.digest(release.archive(previous))
        release.install(previous, self.home, self.digest)
        with self.assertRaisesRegex(ValueError, "Unexpected files"):
            release.install(self.contents, self.home, old_digest)
        self.assertEqual(self.target.resolve().name, old_digest)
        self.assertEqual((cache / "unknown").read_text(), "leave intact")

    def test_rejects_noncanonical_content_and_linked_sources(self):
        self.package.write_bytes(self.package.read_bytes() + b"extra")
        with self.assertRaisesRegex(ValueError, "metadata"):
            release.verify(self.package, release.digest(self.package.read_bytes()))
        entry = self.source / "adapter.py"
        entry.unlink()
        entry.symlink_to(PLUGIN / "adapter.py")
        with self.assertRaisesRegex(ValueError, "regular file"):
            release.build(self.source, self.output)


if __name__ == "__main__":
    unittest.main()
