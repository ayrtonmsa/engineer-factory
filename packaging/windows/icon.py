"""Render the existing desktop artwork at Windows icon sizes."""
from pathlib import Path
import sys

import gi
from PIL import Image

gi.require_version("Rsvg", "2.0")
from gi.repository import Rsvg

svg = Path("packaging/ubuntu/engineer-factory.svg").read_text()
images = []
for size in (16, 24, 32, 48, 64, 128, 256):
    source = svg.replace('width="128" height="128"', f'width="{size}" height="{size}"', 1)
    pixels = Rsvg.Handle.new_from_data(source.encode()).get_pixbuf()
    images.append(Image.frombytes("RGBA", (size, size), pixels.get_pixels()))
images[-1].save(sys.argv[1], sizes=[image.size for image in images], append_images=images[:-1])
