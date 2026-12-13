"""Build, verify and switch local Otter releases without changing Hermes settings."""

import argparse
import hashlib
import io
import re
import stat
import tempfile
import zipfile
from pathlib import Path

FILES = ("LICENSE", "README.md", "__init__.py", "_compat.py", "adapter.py", "otter_channel.py", "plugin.yaml")
MAX_BYTES = 512 * 1024


def read(path: Path) -> bytes:
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected a regular file at {path}")
    with path.open("rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError(f"File too large: {path}")
    return data


def version(files: dict[str, bytes]) -> str:
    manifest = files["plugin.yaml"].decode("utf-8")

    def fields(key: str) -> list[str]:
        return re.findall(rf"^{key}:[ \t]*(\S+)[ \t]*$", manifest, re.MULTILINE)

    versions = fields("version")
    if fields("name") != ["otter"] or fields("kind") != ["platform"]:
        raise ValueError("Expected the Otter platform manifest")
    if len(versions) != 1 or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", versions[0]):
        raise ValueError("Expected one numeric release version")
    return versions[0]


def archive(files: dict[str, bytes]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as package:
        for name in FILES:
            entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            package.writestr(entry, files[name], compress_type=zipfile.ZIP_STORED)
    if out.tell() > MAX_BYTES:
        raise ValueError("Companion exceeds the release size limit")
    return out.getvalue()


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build(source: Path, output: Path) -> Path:
    files = {name: read(source / name) for name in FILES}
    data = archive(files)
    artifact = output / f"otter-hermes-{version(files)}.zip"
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as work:
        staged = Path(work) / artifact.name
        staged.write_bytes(data)
        try:
            artifact.hardlink_to(staged)
        except FileExistsError:
            if read(artifact) != data:
                raise ValueError("This release already exists with different contents. Bump plugin.yaml.")
    return artifact


def verify(artifact: Path, expected: str) -> dict[str, bytes]:
    data = read(artifact)
    if digest(data) != expected:
        raise ValueError("Companion SHA-256 mismatch")
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        if package.namelist() != list(FILES):
            raise ValueError("Unexpected companion files")
        for entry in package.infolist():
            if entry.flag_bits or entry.compress_type != zipfile.ZIP_STORED or entry.file_size != entry.compress_size:
                raise ValueError("Expected stored files only")
        files = {name: package.read(name) for name in FILES}
    if archive(files) != data:
        raise ValueError("Unexpected companion metadata")
    version(files)
    return files


def check_release(folder: Path, expected: str) -> None:
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError("Missing or linked local release directory")
    names = {path.name for path in folder.iterdir()}
    cache = folder / "__pycache__"
    if cache.is_symlink() or ("__pycache__" in names and not cache.is_dir()):
        raise ValueError("Invalid bytecode cache in local release")
    if names - {"__pycache__"} != set(FILES):
        raise ValueError("Local release has unexpected files")
    if digest(archive({name: read(folder / name) for name in FILES})) != expected:
        raise ValueError("Local release has been modified")


def install(files: dict[str, bytes], home: Path, replace: str | None) -> None:
    import fcntl

    if not home.is_absolute() or not home.is_dir():
        raise ValueError("Choose an existing, absolute Hermes home")
    if replace is not None and not re.fullmatch("[0-9a-f]{64}", replace):
        raise ValueError("Expected the current release's SHA-256")
    plugins = home / "plugins"
    releases = home / "otter-releases"
    for folder in (plugins, releases):
        if folder.is_symlink():
            raise ValueError(f"Refusing a linked directory: {folder}")
        folder.mkdir(exist_ok=True)
    target = plugins / "otter"
    sha = digest(archive(files))
    release = releases / sha
    link = Path("..") / releases.name / sha
    lockfile = releases / ".lock"
    if lockfile.is_symlink():
        raise ValueError("Refusing a linked release lock")
    with lockfile.open("a") as lock, tempfile.TemporaryDirectory(dir=releases) as work:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if replace is not None:
            if not target.is_symlink() or target.readlink() != link.with_name(replace):
                raise ValueError("The installed companion does not match --replace-sha256")
            check_release(releases / replace, replace)
        elif target.is_symlink() or target.exists():
            raise ValueError("Already installed. Only local releases can use --replace-sha256.")
        if not release.exists() and not release.is_symlink():
            staged = Path(work) / "content"
            staged.mkdir()
            for name in FILES:
                (staged / name).write_bytes(files[name])
            staged.rename(release)
        check_release(release, sha)
        # A rollback can find bytecode left by the last activation. Load only verified source.
        cache = release / "__pycache__"
        if cache.exists():
            if any(path.is_symlink() or not path.is_file() or path.suffix != ".pyc" for path in cache.iterdir()):
                raise ValueError("Unexpected files in the local bytecode cache")
            cache.rename(Path(work) / "cache")
        if replace is None:
            target.symlink_to(link)
        else:
            pending = Path(work) / "otter"
            pending.symlink_to(link)
            pending.replace(target)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    pack = commands.add_parser("build", help="Package the companion next to this script")
    pack.add_argument("--output", required=True, type=Path)
    for name in ("verify", "install"):
        action = commands.add_parser(name)
        action.add_argument("artifact", type=Path)
        action.add_argument("--sha256", required=True)
        if name == "install":
            action.add_argument("--home", required=True, type=Path)
            action.add_argument("--replace-sha256", help="Replace this exact local release")
    args = parser.parse_args()
    try:
        if args.command == "build":
            artifact = build(Path(__file__).resolve().parent, args.output)
            print(f"{digest(read(artifact))}  {artifact}")
            return
        files = verify(args.artifact, args.sha256)
        if args.command == "install":
            install(files, args.home, args.replace_sha256)
        print(f"otter {version(files)}  {args.sha256}")
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
