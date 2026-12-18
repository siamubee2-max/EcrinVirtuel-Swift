#!/usr/bin/env python3
"""Fail if a privacy usage key the app needs is missing from Info.plist or project.yml.

XcodeGen regenerates Sources/App/Info.plist from the `info.properties` block of
project.yml: a key that lives only in the plist disappears on the next
`xcodegen generate`. That is exactly how NSPhotoLibraryAddUsageDescription was
lost in ed529f8 (28/08/2026) — and without it iOS terminates the app the first
time "Enregistrer dans Photos" is tapped. Runs in CI (`pricing` job).
"""
import plistlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# key -> source pattern proving the app needs it
REQUIRED = {
    "NSCameraUsageDescription": r"AVCaptureDevice|UIImagePickerController|AVCaptureSession",
    "NSPhotoLibraryUsageDescription": r"PhotosPicker|PHPickerViewController",
    "NSPhotoLibraryAddUsageDescription": r"UIImageWriteToSavedPhotosAlbum|PHPhotoLibrary",
    "NSLocationWhenInUseUsageDescription": r"CLLocationManager",
}


def main() -> int:
    sources = "\n".join(p.read_text(errors="ignore") for p in (ROOT / "Sources").rglob("*.swift"))
    plist = plistlib.loads((ROOT / "Sources/App/Info.plist").read_bytes())
    yml = (ROOT / "project.yml").read_text()

    errors = []
    for key, pattern in REQUIRED.items():
        if not re.search(pattern, sources):
            continue  # feature not used: key not required
        if not str(plist.get(key, "")).strip():
            errors.append(f"{key}: absente de Sources/App/Info.plist")
        if not re.search(rf"^\s+{key}:\s*\S", yml, re.M):
            errors.append(f"{key}: absente de project.yml (xcodegen la supprimera)")

    if errors:
        print("Clés de confidentialité manquantes :\n  " + "\n  ".join(errors))
        return 1
    print("Clés de confidentialité présentes dans Info.plist et project.yml.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
