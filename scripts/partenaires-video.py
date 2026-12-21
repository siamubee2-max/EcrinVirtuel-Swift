#!/usr/bin/env python3
"""Assemble the "artisan partners" recruitment video (9:16, voice-over only).

Unlike scripts/lou-montage.py (lip-synced clips of Lou), this one builds every
shot from a still: a real app screenshot inside a phone frame, or a text card,
with a two-line caption (white line, then gold line). Shots are cross-faded and
laid over one continuous voice-over, slightly sped up.

Needs ffmpeg and Pillow (the Homebrew ffmpeg here has no drawtext). Usage:
  python3.14 scripts/partenaires-video.py
"""

import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "docs/marketing/partenaires"
CAPTURES = ASSETS / "captures"
VOICE = ASSETS / "voix-off-artisans.mp3"
OUTPUT = ASSETS / "video-artisans-partenaires.mp4"

WIDTH, HEIGHT, FPS = 1080, 1920, 25
VOICE_TEMPO = 1.15          # the narrator is slow: 52 s -> 45 s
CROSSFADE = 0.3
ZOOM_END = 1.03             # slow push-in over each shot
BACKGROUND = "0x0B0B0B"
GOLD = "0xC9A24B"
WHITE = "0xFFFFFF"
MUTED = "0x9A9A9A"

SERIF = ROOT / "docs/marketing/lou/fonts/Cormorant-Medium.ttf"
SANS = Path("/System/Library/Fonts/Avenir Next.ttc")
FACE_INDEX = {SANS: 2}   # Demi Bold face of the collection

# Phone frame: screenshots are 721 x 1568, shown at native size.
PHONE_X, PHONE_Y = 180, 60
PHONE_BORDER = 5
PHONE_RADIUS = 56
GOLD_DIM = "0x6E5A2C"
CAPTION_Y = (1668, 1750)
AI_NOTICE = "Image générée par IA, pour se faire une idée"


def run(cmd):
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f"ffmpeg failed:\n{' '.join(map(str, cmd))}\n{result.stderr[-2000:]}")


def colour(hex_value):
    return "#" + hex_value[2:]


class Stills:
    """Renders 1080x1920 PNG stills with Pillow."""

    def __init__(self, work):
        self.work = Path(work)

    def _canvas(self):
        return Image.new("RGB", (WIDTH, HEIGHT), colour(BACKGROUND))

    def _text(self, draw, text, font, size, fill, y):
        face = ImageFont.truetype(str(font), size, index=FACE_INDEX.get(font, 0))
        width = draw.textlength(text, font=face)
        draw.text(((WIDTH - width) / 2, y), text, font=face, fill=colour(fill))

    def screenshot(self, name, image, caption, highlight=None, notice=False,
                   crop=None, heading=None):
        """A screenshot in a rounded, gold-bordered frame. `crop` = (y, height)
        keeps a band of it; `highlight` = (x, y, w, h) in screenshot points."""
        shot = Image.open(CAPTURES / image).convert("RGB")
        top = PHONE_Y
        if crop:
            shot = shot.crop((0, crop[0], shot.width, crop[0] + crop[1]))
            top = (CAPTION_Y[0] - crop[1]) // 2 + 60
        canvas = self._canvas()
        draw = ImageDraw.Draw(canvas)
        frame = (PHONE_X - PHONE_BORDER, top - PHONE_BORDER,
                 PHONE_X + shot.width + PHONE_BORDER, top + shot.height + PHONE_BORDER)
        draw.rounded_rectangle(frame, radius=PHONE_RADIUS + PHONE_BORDER,
                               fill=colour(GOLD_DIM))
        mask = Image.new("L", shot.size, 0)
        ImageDraw.Draw(mask).rounded_rectangle(
            (0, 0, shot.width, shot.height), radius=PHONE_RADIUS, fill=255)
        canvas.paste(shot, (PHONE_X, top), mask)
        if highlight:
            x, y, w, h = highlight
            pad = 12
            draw.rounded_rectangle(
                (PHONE_X + x - pad, top + y - pad,
                 PHONE_X + x + w + pad, top + y + h + pad),
                radius=(h + 2 * pad) // 2, outline=colour(WHITE), width=5)
        self._text(draw, caption[0], SANS, 58, WHITE, CAPTION_Y[0])
        self._text(draw, caption[1], SANS, 66, GOLD, CAPTION_Y[1])
        if notice:
            self._text(draw, AI_NOTICE, SANS, 28, MUTED, 1856)
        if heading:
            self._text(draw, heading[0], SANS, 34, GOLD, top - 210)
            self._text(draw, heading[1], SERIF, 88, WHITE, top - 150)
        out = self.work / f"{name}.png"
        canvas.save(out)
        return out

    def card(self, name, lines):
        """A text card. `lines` = [(text, font, size, colour, y), ...]."""
        canvas = self._canvas()
        draw = ImageDraw.Draw(canvas)
        draw.rectangle(((WIDTH - 120) // 2, 560, (WIDTH + 120) // 2, 563),
                       fill=colour(GOLD))
        for text, font, size, fill, y in lines:
            self._text(draw, text, font, size, fill, y)
        out = self.work / f"{name}.png"
        canvas.save(out)
        return out


def build_stills(stills):
    """Returns the ordered shots as (still, start time in the sped-up voice)."""
    keep = [("Vous gardez", SERIF, 96, WHITE, 620),
            ("votre boutique", SANS, 64, GOLD, 800),
            ("vos prix", SANS, 64, GOLD, 900),
            ("vos clients", SANS, 64, GOLD, 1000)]
    return [
        (stills.screenshot("p1", "02-fiche-marque.png",
                           ("En ligne, personne", "ne peut les essayer")), 0.0),
        (stills.screenshot("p2a", "03-essayage-avant.png",
                           ("Une photo du visage,", "de la main, du poignet")), 4.14),
        (stills.screenshot("p2b", "04-essayage-apres.png",
                           ("Votre création,", "portée"), notice=True), 10.3),
        (stills.screenshot("p3a", "04-essayage-apres.png",
                           ("Ils osent,", "ils partagent"),
                           highlight=(69, 1380, 244, 82), notice=True), 13.97),
        (stills.screenshot("p3b", "02-fiche-marque.png",
                           ("Un bouton les envoie", "sur votre site"),
                           highlight=(538, 972, 107, 34)), 17.6),
        (stills.card("p4a", keep), 21.48),
        (stills.card("p4b", keep + [
            ("0 %", SERIF, 220, WHITE, 1180),
            ("de commission", SANS, 64, GOLD, 1420)]), 25.6),
        (stills.screenshot("p5", "05-formulaire.png",
                           ("Les 20 premiers :", "c'est gratuit"),
                           crop=(730, 838),
                           heading=("CANDIDATURE DANS L'APP", "Artisans fondateurs")), 28.09),
        (stills.card("p6", [
            ("En échange ?", SERIF, 110, WHITE, 640),
            ("Parlez de l'essayage", SANS, 64, GOLD, 860),
            ("à votre communauté.", SANS, 64, GOLD, 960),
            ("C'est tout.", SERIF, 84, WHITE, 1160)]), 35.83),
        (stills.card("p7", [
            ("L'Écrin Virtuel", SERIF, 130, GOLD, 640),
            ("Vos créations méritent", SERIF, 76, WHITE, 860),
            ("d'être essayées.", SERIF, 76, WHITE, 960),
            ("Devenez artisan fondateur", SANS, 56, GOLD, 1200),
            ("Répondez simplement à ce message", SANS, 44, WHITE, 1300),
            ("Application iPhone · App Store", SANS, 34, MUTED, 1560),
            ("Essayages générés par IA", SANS, 28, MUTED, 1620)]), 40.61),
    ]


def voice_length():
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", VOICE], capture_output=True, text=True, check=True)
    return float(out.stdout.strip()) / VOICE_TEMPO


def assemble(shots, total):
    starts = [start for _, start in shots] + [total]
    inputs, chain = [], []
    for index, (still, _) in enumerate(shots):
        length = starts[index + 1] - starts[index]
        if index < len(shots) - 1:
            length += CROSSFADE
        frames = round(length * FPS)
        inputs += ["-i", still]
        # Upscale before zoompan, otherwise the slow zoom jitters.
        chain.append(
            f"[{index}:v]scale={WIDTH * 2}:{HEIGHT * 2},"
            f"zoompan=z='1+{ZOOM_END - 1}*on/{frames}':d={frames}"
            f":x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'"
            f":s={WIDTH}x{HEIGHT}:fps={FPS},format=yuv420p[v{index}]")
    previous = "[v0]"
    for index in range(1, len(shots)):
        label = f"[x{index}]"
        chain.append(f"{previous}[v{index}]xfade=transition=fade"
                     f":duration={CROSSFADE}:offset={starts[index]:.3f}{label}")
        previous = label
    audio = len(shots)
    chain.append(f"[{audio}:a]atempo={VOICE_TEMPO},loudnorm=I=-14:TP=-1.5:LRA=11,"
                 f"apad,atrim=0:{total:.3f}[a]")
    run(["ffmpeg", "-y", *inputs, "-i", VOICE,
         "-filter_complex", ";".join(chain), "-map", previous, "-map", "[a]",
         "-t", f"{total:.3f}", "-r", str(FPS),
         "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart",
         OUTPUT])


def main():
    missing = [path for path in (VOICE, SERIF, SANS) if not path.exists()]
    if missing:
        sys.exit(f"Missing: {', '.join(map(str, missing))}")
    end_card_hold = 3.5
    total = voice_length() + end_card_hold
    with tempfile.TemporaryDirectory() as work:
        shots = build_stills(Stills(work))
        assemble(shots, total)
    print(f"{OUTPUT} ({total:.1f} s)")


if __name__ == "__main__":
    main()
