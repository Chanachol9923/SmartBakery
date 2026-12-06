# -*- coding: utf-8 -*-
"""Write EXIF-normalised, downscaled copies of the shoot.

The phone stored every frame portrait with EXIF Orientation 6. Pillow applies
that rotation on open, OpenCV does not, so the two libraries disagree about
which way is up. Rather than carry that ambiguity into the labels, bake the
rotation in once and work from the result everywhere.

Also downscales to LONG_SIDE - the items are large in frame, so 4000px buys
nothing for training and costs a lot of disk and IO.
"""
import os
from PIL import Image, ImageOps

SRC = "1yamazaki"
DST = "images_norm"
LONG_SIDE = 1600


def main():
    os.makedirs(DST, exist_ok=True)
    files = sorted(os.listdir(SRC))
    for n, f in enumerate(files):
        im = Image.open(os.path.join(SRC, f))
        im = ImageOps.exif_transpose(im).convert("RGB")
        w, h = im.size
        s = LONG_SIDE / float(max(w, h))
        if s < 1:
            im = im.resize((round(w * s), round(h * s)), Image.LANCZOS)
        im.save(os.path.join(DST, f), quality=92)
        if n % 50 == 0:
            print("%3d/%d" % (n, len(files)))
    print("wrote %d images to %s/" % (len(files), DST))


if __name__ == "__main__":
    main()
