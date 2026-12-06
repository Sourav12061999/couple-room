import argparse
import os
import plistlib
import stat
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


PROJECT = Path(__file__).resolve().parents[1]
DESTINATION = PROJECT / "artifacts/couple-room-mac-test.zip"


def archive_bundle(package, bundle):
    for path in sorted([bundle, *bundle.rglob("*")]):
        name = path.relative_to(bundle.parent).as_posix()
        if path.is_symlink():
            if not path.resolve(strict=True).is_relative_to(bundle):
                raise ValueError(f"Bundle link points outside the bundle: {name}")
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = (stat.S_IFLNK | 0o777) << 16
            package.writestr(entry, os.readlink(path))
        else:
            package.write(path, name)


def main():
    parser = argparse.ArgumentParser(description="Package a built local Mac test app without running it.")
    parser.add_argument("build_products", type=Path, help="Xcode's macOS Debug products directory")
    parser.add_argument("webrtc_license", type=Path, help="The LICENSE from the pinned WebRTC XCFramework")
    args = parser.parse_args()
    bundle = (args.build_products / "CoupleRoom.app").resolve()
    with (bundle / "Contents/Info.plist").open("rb") as info_file:
        info = plistlib.load(info_file)
    if (info.get("CFBundleIdentifier"), info.get("CoupleAPIURL")) != ("dev.coupleroom.app", "http://localhost:8787"):
        parser.error("Expected a Couple Room macOS Debug build targeting localhost:8787.")
    if not args.webrtc_license.is_file():
        parser.error("Supply the LICENSE from the WebRTC framework used to build the app.")

    DESTINATION.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DESTINATION.parent) as scratch:
        archive = Path(scratch) / DESTINATION.name
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as package:
            archive_bundle(package, bundle)
            package.write(args.webrtc_license, "WebRTC-LICENSE.txt")
            package.writestr(
                "INSTALL.txt",
                "Couple Room for Mac\n\n"
                "This is an unnotarized local development build. It connects to the\n"
                "Couple Room Worker at http://localhost:8787. Start the local Worker\n"
                "from the project before signing in.\n",
            )
        with ZipFile(archive) as package:
            if package.testzip() is not None:
                raise ValueError("ZIP verification failed")
        archive.replace(DESTINATION)
    print(f"{DESTINATION.relative_to(PROJECT)} ({DESTINATION.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
