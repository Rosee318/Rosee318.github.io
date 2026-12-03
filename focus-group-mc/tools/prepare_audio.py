#!/usr/bin/env python3
"""Create small, independently playable transcription files. Original is untouched.

Requires ffmpeg and ffprobe on PATH. No network, API key, or Python packages.
Usage: python3 prepare_audio.py audio.webm --group FGI-001 --mc MC-01
"""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path


def digest(path):
    hasher = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            hasher.update(block)
    return hasher.hexdigest()


def prepare(source, destination, group="", mc="", seconds=600):
    source = Path(source).expanduser().resolve(strict=True)
    destination = Path(destination).expanduser().resolve()
    if not source.is_file():
        raise ValueError("Input must be an audio file.")
    if destination.exists():
        raise ValueError("Output folder already exists. Choose a new --output folder; no files were overwritten.")
    if not 1 <= seconds <= 600:
        raise ValueError("--seconds must be between 1 and 600.")
    for executable in ("ffmpeg", "ffprobe"):
        if not shutil.which(executable):
            raise RuntimeError("Install FFmpeg (including ffprobe) from https://ffmpeg.org/download.html first.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    source_hash = digest(source)
    prefix = re.sub(r"[^\w-]", "_", source.stem, flags=re.UNICODE)[:80] or "audio"
    # Work in a new directory and rename only after every output passes validation.
    with tempfile.TemporaryDirectory(prefix="focus-room-", dir=destination.parent) as temporary:
        temp_path = Path(temporary)
        subprocess.run([
            "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", str(source),
            "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame",
            "-b:a", "64k", "-reservoir", "0", "-f", "segment", "-segment_time", str(seconds),
            "-reset_timestamps", "1", str(temp_path / (prefix + "_part%03d.mp3")),
        ], check=True, stdin=subprocess.DEVNULL)
        parts = sorted(temp_path.glob("*.mp3"))
        if not parts:
            raise RuntimeError("FFmpeg produced no audio files.")
        manifest = {"schema": "focus-room-audio-parts/v1", "sourceFilename": source.name,
                    "sourceSha256": source_hash, "groupId": group, "mcId": mc,
                    "note": "Part offsets are approximate container offsets, not sentence timestamps. Keep the original audio.",
                    "parts": []}
        offset = 0.0
        for index, part in enumerate(parts):
            if not 0 < part.stat().st_size < 25000000:
                raise RuntimeError("An output part is empty or exceeds the transcription size limit.")
            info = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(part)
            ], text=True))
            duration = float(info["format"]["duration"])
            if duration <= 0:
                raise RuntimeError("An output part has no playable duration.")
            metadata = {"schema": "focus-room-recording-metadata/v1", "groupId": group, "mcId": mc,
                        "sessionId": source_hash[:24], "recordingId": digest(part), "filename": part.name,
                        "sourceFilename": source.name, "sourceSha256": source_hash, "partIndex": index + 1,
                        "partCount": len(parts), "approximateSourceStartSeconds": round(offset, 3),
                        "duration": duration, "mimeType": "audio/mpeg", "sizeBytes": part.stat().st_size}
            part.with_suffix(".metadata.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
            manifest["parts"].append(metadata)
            offset += duration
        (temp_path / "parts-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        # Move completed contents together. Do not replace an existing directory.
        destination.mkdir(exist_ok=False)
        for output in temp_path.iterdir():
            shutil.move(str(output), str(destination / output.name))
    return manifest


def main():
    parser = argparse.ArgumentParser(description="원본을 유지하고 전사용 MP3를 최대 10분 단위로 만듭니다. 네트워크 전송 없음.")
    parser.add_argument("audio", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--group", default="")
    parser.add_argument("--mc", default="")
    parser.add_argument("--seconds", type=int, default=600)
    args = parser.parse_args()
    destination = args.output or args.audio.with_name(args.audio.stem + "_transcription_parts")
    try:
        manifest = prepare(args.audio, destination, args.group, args.mc, args.seconds)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"준비 실패: {error}\n")
    print(f"완료: {len(manifest['parts'])}개 음성 파일과 정보 파일을 {destination}에 저장했습니다.")
    print(".mp3와 .metadata.json 파일을 함께 Drive의 01_녹음_업로드 폴더에 올리세요. 원본 녹음은 별도로 보관하세요.")


if __name__ == "__main__":
    main()
