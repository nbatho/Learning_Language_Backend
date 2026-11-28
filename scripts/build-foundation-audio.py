"""Build versioned PCM audio for original foundation listening scripts."""

import argparse
import hashlib
import json
import re
import subprocess
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "data" / "curriculum" / "foundation"
VOICES = {"en": ("en-us", "en-us+f3"), "zh": ("cmn", "cmn+f3")}


def read_json(name):
    return json.loads((ROOT / name).read_text(encoding="utf-8"))


def collect_scripts(language):
    for lesson in read_json(f"{language}-source.json")["lessons"]:
        for index, stimulus in enumerate(lesson["stimuli"], start=1):
            if stimulus["type"] != "audio":
                continue
            transcript = stimulus["transcript"]
            lines = re.split(r"(?:^|\s+)(?:[A-Z][a-z]*|老师|学生):\s*", transcript)
            yield f"{lesson['key']}-{index}", [line.strip() for line in lines if line.strip()], transcript
    for exam in read_json(f"{language}-assessments.json"):
        lines = exam["listening"]["lines"]
        yield exam["key"], lines, "\n".join(lines)


def render(engine, data_parent, language, lines, directory):
    clips = []
    with tempfile.TemporaryDirectory(dir=directory) as temporary:
        work = Path(temporary)
        source, output = work / "script.txt", work / "line.wav"
        for index, line in enumerate(lines):
            source.write_text(line, encoding="utf-8")
            subprocess.run([
                engine, *([f"--path={data_parent}"] if data_parent else []),
                "-v", VOICES[language][index % len(VOICES[language])],
                "-s", "133" if language == "en" else "125", "-b", "1",
                "-f", str(source), "-w", str(output),
            ], check=True, capture_output=True)
            with wave.open(str(output), "rb") as reader:
                rate = reader.getframerate()
                if reader.getsampwidth() != 2 or reader.getnchannels() != 1:
                    raise ValueError("Expected 16-bit mono PCM")
                samples = reader.readframes(reader.getnframes())
                if len(samples) < rate // 4:
                    raise ValueError(f"Missing synthesized speech for line {index + 1}")
                clips.append((rate, samples))
        rate = clips[0][0]
        if any(sample_rate != rate for sample_rate, _ in clips):
            raise ValueError("Mixed sample rates")
        frames = (b"\x00\x00" * (rate // 4)).join(samples for _, samples in clips)
        joined = work / "clip.wav"
        with wave.open(str(joined), "wb") as writer:
            writer.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            writer.writeframes(frames)
        return joined.read_bytes(), round(len(frames) / (2 * rate), 2)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", default="espeak-ng")
    parser.add_argument("--data-parent", help="Directory containing espeak-ng-data for a portable installation")
    args = parser.parse_args()
    directory = ROOT / "audio"
    directory.mkdir(exist_ok=True)
    index = {}
    for language in VOICES:
        for key, lines, transcript in collect_scripts(language):
            data, duration = render(args.engine, args.data_parent, language, lines, directory)
            digest = hashlib.sha256(data).hexdigest()
            name = f"{digest}.wav"
            (directory / name).write_bytes(data)
            index[key] = {
                "file": name,
                "transcriptSha256": hashlib.sha256(transcript.encode("utf-8")).hexdigest(),
                "durationSeconds": duration,
            }
    (ROOT / "audio-index.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n",
    )
    print(f"Built {len(index)} clips")


if __name__ == "__main__":
    main()
