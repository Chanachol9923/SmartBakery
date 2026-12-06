# -*- coding: utf-8 -*-
"""Classes for the Yamazaki bakery tray project (10 fixed ids).

Ids follow the official product list, so they never shift as more shoots land.

`1yamazaki/` was shot in two parts:
  * idx 0-185   one product at a time (1 or 2 pieces of the SAME class per
                tray), so the class is known from the file's position in the
                sequence - see SINGLE_BLOCKS.
  * idx 186-278 mixed trays. The class cannot be read off the filename there;
                each item has to be classified from its own crop.
"""

CLASSES = [
    # id, yolo name,                 thai name
    (0, "zebra_croissant",           "ซีบร้าครัวซองต์"),
    (1, "chocolate_messy",           "ช็อกโกแลตเมสซี่"),
    (2, "cream_cheese_garlic_bread", "ขนมปังกระเทียมครีมชีส"),
    (3, "cheese_wiener_roll",        "ขนมปังชีสเวียนเนอร์โรล"),
    (4, "orange_sweet_potato_bun",   "ขนมปังมันเทศสีส้ม"),
    (5, "chocolate_snack",           "ช็อกโกแลตสแน็ค"),
    (6, "yamazaki_waffle",           "ยามาซากิวาฟเฟิล"),
    (7, "dorayaki",                  "โดรายากิไส้ถั่วแดง"),
    (8, "sweet_potato_bread",        "ขนมปังมันเทศ"),
    (9, "five_beans_bun",            "ขนมปังถั่วห้าชนิด"),
]

NAMES = [c[1] for c in CLASSES]
THAI = {c[1]: c[2] for c in CLASSES}

# (first_idx, last_idx, class_id) - inclusive, over sorted(os.listdir(SRC))
SINGLE_BLOCKS = [
    (0,   12, 0),   # zebra croissant
    (13,  26, 6),   # waffle
    (27,  37, 3),   # cheese wiener roll
    (38,  48, 2),   # cream cheese garlic bread
    (49,  58, 7),   # dorayaki (in plastic wrap)
    (59,  68, 1),   # chocolate messy
    (69,  78, 5),   # chocolate snack (twist)
    (79,  91, 8),   # sweet potato bread (cut face + top crust)
    (92, 101, 9),   # five beans bun
    (102, 116, 4),  # orange sweet potato bun (purple)
    (117, 120, 9),  # five beans bun - pairs
    (121, 128, 8),  # sweet potato bread - pairs
    (129, 130, 4),  # orange sweet potato bun - pairs
    (131, 132, 9),  # five beans bun - pairs
    (133, 140, 7),  # dorayaki - pairs
    (141, 144, 6),  # waffle - pairs
    (145, 153, 5),  # chocolate snack - pairs
    (154, 163, 0),  # zebra croissant - pairs
    (164, 170, 1),  # chocolate messy - pairs
    (171, 178, 2),  # cream cheese garlic bread - pairs
    (179, 185, 3),  # cheese wiener roll - pairs
]

MIXED_FROM = 186   # idx >= this holds trays with more than one class


def class_of_index(i):
    """Class id for a single-class image, or None once the mixed trays start."""
    for lo, hi, cid in SINGLE_BLOCKS:
        if lo <= i <= hi:
            return cid
    return None
